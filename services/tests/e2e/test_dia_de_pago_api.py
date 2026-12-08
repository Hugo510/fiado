"""Día de pago de punta a punta en local: HTTP, DynamoDB Local, simulador y reloj simulado.

El reloj se mueve como lo hace `npm run payday -- --at …`. Aquí se comprueba
contra las escrituras condicionales reales de DynamoDB que dos ejecuciones
simultáneas mandan una sola solicitud, que salen como máximo dos al día y que
nada sale sin consentimiento ni en horario de silencio.
"""

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from fiado.domain.errors import Conflict
from fiado.entrypoints import bootstrap
from fiado.entrypoints import payday as payday_lambda
from fiado.infrastructure.pey_simulator import SimulatedPeyGateway
from fiado_local.payday import parse_moment
from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, _items, api, emit  # noqa: F401
from tests.e2e.test_mi_cuenta_api import _link

pytestmark = pytest.mark.integration
ZONE = "America/Mexico_City"
THURSDAY, FRIDAY, SATURDAY = "2026-12-10", "2026-12-11", "2026-12-12"


@pytest.fixture
def clock(local_env, monkeypatch, tmp_path):
    """El reloj simulado, compartido por la API local, el proceso y el simulador."""
    monkeypatch.setenv(bootstrap.SIMULATED_CLOCK_VARIABLE, str(tmp_path / "reloj.json"))
    bootstrap.reset()
    simulated = bootstrap.simulated_clock()
    assert simulated is not None

    def at(day: str, hour: int, minute: int = 0) -> None:
        simulated.set_to(parse_moment(f"{day} {hour:02d}:{minute:02d}", ZONE))

    at(THURSDAY, 12)
    return at


@pytest.fixture
def simulator(local_env, clock) -> SimulatedPeyGateway:
    return SimulatedPeyGateway(
        state_path=Path(local_env["PEY_SIMULATOR_STATE"]), clock=bootstrap._clock
    )


def _put(api: Api, path: str, body: dict, token: str = "dev-employee", public: bool = False):  # noqa: F811
    request = urllib.request.Request(
        f"{api.base}{path}",
        method="PUT",
        data=json.dumps(body).encode(),
        headers={"authorization": f"Bearer {token}", "content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def _fridays(api: Api, customer_id: str, **extra) -> dict:  # noqa: F811
    status, body = _put(
        api,
        f"/api/customers/{customer_id}/payday",
        {"frequency": "WEEKLY", "day": 5, **extra},
    )
    assert status == 200, body
    return body["customer"]["payday"]


def _today(api: Api, token: str = "dev-employee") -> list[dict]:  # noqa: F811
    status, body = api.get("/api/paydays/today", token)
    assert status == 200, body
    return body["entries"]


def _payday_charges(dynamodb_table) -> list[dict]:
    return [c for c in _items(dynamodb_table, "CHARGE#") if c["origin"]["S"] == "PAYDAY"]


def _run() -> dict:
    return payday_lambda.handler({}, None)


def test_recorrido_del_dia_de_pago_con_dos_intentos_y_pago(
    api: Api,  # noqa: F811
    emit,  # noqa: F811
    clock,
    dynamodb_table,
    capfd,
    caplog,
) -> None:
    customer_id, _ = api.customer_with_debts(8_000, 12_000)

    # Encender el cobro automático exige que la tienda confirme la autorización.
    status, refused = _put(
        api,
        f"/api/customers/{customer_id}/payday",
        {"frequency": "WEEKLY", "day": 5, "autoPush": True},
    )
    assert status == 400 and refused["code"] == "AUTO_PUSH_CONSENT_REQUIRED"
    payday = _fridays(api, customer_id, autoPush=True, consentConfirmed=True)
    assert payday == {
        "frequency": "WEEKLY",
        "day": 5,
        "nextDueDate": FRIDAY,
        "autoPush": True,
        "autoPushConsentAt": payday["autoPushConsentAt"],
    }
    assert _today(api) == []  # es jueves

    # Viernes temprano: todavía no es la hora del negocio.
    clock(FRIDAY, 9, 50)
    assert _run()["sent"] == 0
    [entry] = _today(api)
    assert (entry["status"], entry["scheduledHour"]) == ("SCHEDULED", 10)
    assert entry["customer"]["id"] == customer_id and "phone" not in entry["customer"]

    # A las 10 sale la primera, por todo lo disponible y con 10 minutos de vigencia.
    clock(FRIDAY, 10, 5)
    report = _run()
    assert (report["date"], report["sent"], report["failed"]) == (FRIDAY, 1, 0)
    assert _run()["sent"] == 0  # la siguiente ejecución no repite
    [entry] = _today(api)
    first = entry["charge"]
    assert entry["status"] == "SENT"
    assert (entry["attempts"], entry["sentAt"], entry["paidAt"]) == (1, first["createdAt"], None)
    assert (first["origin"], first["channel"], first["amountCents"]) == ("PAYDAY", "PUSH", 20_000)
    assert first["validUntil"] - first["createdAt"] == 600

    # No pagó: venció sola, y el segundo intento espera a su hora.
    clock(FRIDAY, 12)
    assert _run()["sent"] == 0
    [entry] = _today(api)
    assert (entry["status"], entry["scheduledHour"], entry["charge"]) == ("SCHEDULED", 18, None)

    clock(FRIDAY, 18, 5)
    assert _run()["sent"] == 1
    [entry] = _today(api)
    second = entry["charge"]
    assert entry["status"] == "SENT" and second["id"] != first["id"]
    assert (entry["attempts"], entry["sentAt"]) == (2, second["createdAt"])

    # Paga la segunda: comprobante con origen día de pago y aviso en mostrador.
    assert emit("normal", second) == ["RECORDED"]
    [entry] = _today(api)
    assert entry["status"] == "PAID" and entry["customer"]["balanceCents"] == 0
    assert second["createdAt"] <= entry["paidAt"] <= bootstrap.now()
    events = api.get("/api/events?since=2000-01-01T00:00:00Z")[1]["events"]
    assert [(e["type"], e["origin"]) for e in events] == [("CHARGE_PAID", "PAYDAY")]

    # Nunca más de dos solicitudes automáticas en el día.
    clock(FRIDAY, 19)
    assert _run()["sent"] == 0
    assert len(_payday_charges(dynamodb_table)) == 2

    # Al día siguiente la fecha avanza al próximo viernes sin enviar nada.
    clock(SATURDAY, 10, 5)
    report = _run()
    assert (report["sent"], report["advanced"]) == (0, 1)
    customers = api.get("/api/customers", OWNER)[1]["customers"]
    assert customers[0]["payday"]["nextDueDate"] == "2026-12-18"
    assert _today(api) == []

    assert "payday_run" in caplog.text
    logged = "".join(capfd.readouterr()) + caplog.text
    for secret in ("5555550101", "Lupita", "Ficticia"):
        assert secret not in logged


def test_dos_ejecuciones_simultaneas_mandan_una_sola_solicitud(
    api: Api,  # noqa: F811
    clock,
    dynamodb_table,
) -> None:
    customer_id, _ = api.customer_with_debts(15_000)
    _fridays(api, customer_id, autoPush=True, consentConfirmed=True)
    clock(FRIDAY, 10, 5)
    reports: list[dict] = []
    start = threading.Barrier(4)

    def run() -> None:
        start.wait()
        reports.append(_run())

    threads = [threading.Thread(target=run) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len(reports) == 4 and sum(report["sent"] for report in reports) == 1
    assert len(_payday_charges(dynamodb_table)) == 1
    [run_item] = _items(dynamodb_table, "PAYRUN#")
    assert run_item["attempts"]["N"] == "1"

    # El intento se cuenta con una escritura condicional: quien llega tarde, choca.
    with pytest.raises(Conflict):
        bootstrap.ledger().claim_auto_attempt(
            customer_id, FRIDAY, attempts_before=0, at=bootstrap._clock()
        )


def test_sin_consentimiento_o_en_horario_de_silencio_no_sale_nada(
    api: Api,  # noqa: F811
    clock,
    dynamodb_table,
) -> None:
    quiet, _ = api.customer_with_debts(9_000)
    _fridays(api, quiet, autoPush=True, consentConfirmed=True)
    status, other = api.post(
        "/api/customers", {"name": "Chuy Ficticio", "phone": "5555550102", "consent": True}
    )
    assert status == 201
    no_consent = other["customer"]["id"]
    api.post("/api/debts", {"customerId": no_consent, "concept": "Nota", "amountCents": 5_000})
    _fridays(api, no_consent)

    # Sin consentimiento: aparece en «Hoy cobran», pero el proceso no le manda nada.
    clock(FRIDAY, 10, 5)
    assert _run()["sent"] == 1
    by_id = {entry["customer"]["id"]: entry for entry in _today(api)}
    assert by_id[no_consent]["status"] == "NO_AUTO" and by_id[quiet]["status"] == "SENT"

    # La tienda sí puede mandarlo a mano; repetir devuelve el mismo cobro.
    status, pushed = api.post(f"/api/customers/{no_consent}/payday/push")
    assert status == 201 and pushed["charge"]["origin"] == "PAYDAY"
    assert (
        api.post(f"/api/customers/{no_consent}/payday/push")[1]["charge"]["id"]
        == (pushed["charge"]["id"])
    )

    # De noche el proceso corre, pero el segundo intento ya no sale.
    clock(FRIDAY, 21, 5)
    assert _run()["sent"] == 0
    assert len(_payday_charges(dynamodb_table)) == 2
    [run_item] = [r for r in _items(dynamodb_table, "PAYRUN#") if quiet in r["SK"]["S"]]
    assert run_item["attempts"]["N"] == "1"


def test_pey_con_limite_de_llamadas_no_gasta_el_intento(
    api: Api,  # noqa: F811
    clock,
    simulator,
    dynamodb_table,
) -> None:
    customer_id, _ = api.customer_with_debts(9_000)
    _fridays(api, customer_id, autoPush=True, consentConfirmed=True)
    clock(FRIDAY, 10, 5)
    simulator.arm("rate-limited")

    report = _run()
    assert (report["sent"], report["rate_limited"]) == (0, True)
    assert api.balance(customer_id) == 9_000
    assert [entry["status"] for entry in _today(api)] == ["SCHEDULED"]

    assert _run()["sent"] == 1


def test_el_cliente_fija_su_dia_de_pago_desde_mi_cuenta(api: Api, clock) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(9_000)
    token = _link(api, customer_id)["token"]

    status, body = _put(
        api, "/public/payday", {"frequency": "MONTHLY", "day": "LAST", "autoPush": True}, token
    )
    assert status == 200, body
    assert body["payday"] == {
        "frequency": "MONTHLY",
        "day": "LAST",
        "nextDueDate": "2026-12-31",
        "autoPush": True,
        "autoPushConsentAt": body["payday"]["autoPushConsentAt"],
    }
    # Mi cuenta y la tienda ven lo mismo.
    request = urllib.request.Request(
        f"{api.base}/public/account", headers={"authorization": f"Bearer {token}"}
    )
    with urllib.request.urlopen(request) as response:
        account = json.loads(response.read())
    assert account["customer"]["payday"] == body["payday"]
    seen = api.get("/api/customers", OWNER)[1]["customers"][0]["payday"]
    assert seen == body["payday"]

    assert _put(api, "/public/payday", {"frequency": "DAILY"}, token)[0] == 400
    assert (
        _put(api, "/public/payday", {"frequency": "WEEKLY", "day": 5}, "no-es-un-token")[0] == 404
    )

    # Lo quita: sin día de pago tampoco hay cobro automático.
    status, body = _put(api, "/public/payday", {"frequency": None}, token)
    assert status == 200 and body["payday"] is None


def test_las_horas_del_dia_de_pago_son_ajustes_del_dueno(api: Api, clock) -> None:  # noqa: F811
    settings = api.get("/api/settings", OWNER)[1]["settings"]
    assert (settings["paydayHour"], settings["paydayRetryHour"]) == (10, 18)
    assert settings["paydayPushValiditySeconds"] == 600
    base = {"publicAccountEnabled": True, "minPartialCents": settings["minPartialCents"]}

    status, body = _put(api, "/api/settings", {**base, "paydayHour": 9, "paydayRetryHour": 17})
    assert status == 403
    status, body = _put(
        api, "/api/settings", {**base, "paydayHour": 22, "paydayRetryHour": 23}, OWNER
    )
    assert status == 400 and body["code"] == "INVALID_PAYDAY_HOURS"
    status, body = _put(
        api, "/api/settings", {**base, "paydayHour": 9, "paydayRetryHour": 17}, OWNER
    )
    assert status == 200 and body["settings"]["paydayHour"] == 9

    customer_id, _ = api.customer_with_debts(9_000)
    _fridays(api, customer_id, autoPush=True, consentConfirmed=True)
    clock(FRIDAY, 9, 5)
    assert _run()["sent"] == 1


def test_los_casos_abiertos_se_cuentan_por_su_indice_y_el_proceso_mide_los_viejos(
    api: Api,  # noqa: F811
    emit,  # noqa: F811
    clock,
    dynamodb_table,
) -> None:
    _, debts = api.customer_with_debts(8_000)
    charge = api.charge(debts)
    assert emit("wrong-amount", charge) == ["RECORDED"]
    assert api.get("/api/summary", OWNER)[1]["openExceptions"] == 1
    ledger = bootstrap.ledger()
    assert ledger.count_open_exceptions(before=bootstrap.now() - 86_400) == 0
    assert _run()["stale_exceptions"] == 0

    # Un día después sigue sin revisar: el proceso lo mide para la alarma.
    clock(FRIDAY, 13)
    assert _run()["stale_exceptions"] == 1

    [case] = api.get("/api/exceptions", OWNER)[1]["open"]
    # «Reintentar aplicar» es solo para pagos guardados por un choque, y solo del dueño.
    status, body = api.post(f"/api/exceptions/{case['id']}/retry", {}, OWNER)
    assert (status, body["code"]) == (409, "NOT_RETRYABLE")
    status, _ = api.post(f"/api/exceptions/{case['id']}/retry", {}, EMPLOYEE)
    assert status == 403
    status, _ = api.post(f"/api/exceptions/{case['id']}/resolve", {"note": "Revisado"}, OWNER)
    assert status == 200
    # Resuelto, sale del índice de casos abiertos.
    assert ledger.count_open_exceptions() == 0
    assert _run()["stale_exceptions"] == 0
    assert api.get("/api/summary", OWNER)[1]["openExceptions"] == 0
    [item] = _items(dynamodb_table, "EXC#")
    assert "GSI1PK" not in item and item["status"]["S"] == "RESOLVED"


def test_el_proceso_vence_los_cobros_caducados_de_todo_el_negocio(
    api: Api,  # noqa: F811
    clock,
    dynamodb_table,
) -> None:
    """Nadie abrió su cuenta ni cobró de nuevo: los suelta el proceso de cada 15 minutos."""
    clock(THURSDAY, 12)
    first_id, first_debts = api.customer_with_debts(8_000)
    status, created = api.post(
        "/api/customers", {"name": "Otro Ficticio", "phone": "5555550102", "consent": True}
    )
    assert status == 201
    second_id = created["customer"]["id"]
    status, noted = api.post(
        "/api/debts", {"customerId": second_id, "concept": "Pan", "amountCents": 5_000}
    )
    assert status == 201
    second_debts = [noted["debt"]["id"]]
    api.charge(first_debts)
    api.charge(second_debts)
    assert _run()["expired_charges"] == 0  # siguen vigentes

    clock(THURSDAY, 14)
    report = _run()
    assert report["expired_charges"] == 2
    statuses = sorted(item["status"]["S"] for item in _items(dynamodb_table, "CHARGE#"))
    assert statuses == ["EXPIRED", "EXPIRED"]
    customers = {each["id"]: each for each in api.get("/api/customers", OWNER)[1]["customers"]}
    assert customers[first_id]["availableCents"] == 8_000
    assert customers[second_id]["availableCents"] == 5_000
    assert _run()["expired_charges"] == 0
