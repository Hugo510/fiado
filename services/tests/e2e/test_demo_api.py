"""La tienda de demostración de punta a punta en local, sobre DynamoDB Local.

Cubre los criterios de la entrega: pago simulado (baja las notas, comprobante
marcado, separado en el corte), solicitud al celular fuera de lista rechazada,
tope diario, restablecer (solo con el negocio de demostración) y los candados
con `DEMO_MODE` apagado.
"""

import importlib
import json
import threading
import urllib.error
import urllib.request

import pytest

from fiado.application.ports import DemoSourceNotAllowed, PaymentSource, StoredPayment
from fiado.demo_mode import DEMO_STORE_ID, DEMO_STORE_NAME, DemoStoreMismatch
from fiado.domain.payments import Channel, PaymentNotification
from fiado_local.server import create_server, load_routes
from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api  # noqa: F401

pytestmark = pytest.mark.integration


def _reload_entrypoints() -> None:
    """Las Lambdas deciden sus rutas al cargar: se recargan al cambiar `DEMO_MODE`."""
    from fiado.entrypoints import api as api_module
    from fiado.entrypoints import bootstrap, public

    bootstrap.reset()
    importlib.reload(api_module)
    importlib.reload(public)


@pytest.fixture
def demo_env(local_env, monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "1")
    monkeypatch.setenv("STORE_ID", DEMO_STORE_ID)
    local_env["STORE_ID"] = DEMO_STORE_ID
    _reload_entrypoints()
    yield local_env
    monkeypatch.delenv("DEMO_MODE")
    _reload_entrypoints()


@pytest.fixture
def demo(demo_env, dynamodb_table) -> Api:
    server = create_server(port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield Api(f"http://127.0.0.1:{server.server_address[1]}")
    server.shutdown()
    server.server_close()


def _public(api: Api, method: str, path: str, token: str | None, body=None):  # noqa: F811
    request = urllib.request.Request(
        f"{api.base}{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            **({"authorization": f"Bearer {token}"} if token else {}),
            **({"content-type": "application/json"} if body is not None else {}),
        },
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def _token(api: Api, customer_id: str) -> str:  # noqa: F811
    status, body = api.get(f"/api/customers/{customer_id}/link", OWNER)
    assert status == 200, body
    return body["link"]["token"]


def _summary(api: Api) -> dict:  # noqa: F811
    status, body = api.get("/api/summary", OWNER)
    assert status == 200, body
    return body


# --- El servidor dice que es la demostración -------------------------------------------


def test_el_servidor_dice_que_es_la_tienda_de_demostracion(demo: Api) -> None:
    store = demo.get("/api/me", OWNER)[1]["store"]
    assert store["demo"] is True
    assert store["id"] == DEMO_STORE_ID and store["name"] == DEMO_STORE_NAME

    customer_id, _ = demo.customer_with_debts(5_000)
    status, account = _public(demo, "GET", "/public/account", _token(demo, customer_id))
    assert status == 200 and account["store"] == {"name": DEMO_STORE_NAME, "demo": True}


# --- Pago simulado ------------------------------------------------------------------------


def test_el_pago_simulado_baja_las_notas_y_su_comprobante_dice_que_es_de_demostracion(
    demo: Api, dynamodb_table
) -> None:
    customer_id, debts = demo.customer_with_debts(8_000, 12_000)
    charge = demo.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 10_000, "channel": "QR"}
    )[1]["charge"]

    status, body = demo.post(f"/api/charges/{charge['id']}/simulate-payment")

    assert status == 200, body
    assert body["charge"]["status"] == "PAID"
    assert demo.balance(customer_id) == 10_000
    assert demo.debt_statuses(customer_id, debts) == ["PAID", "OPEN"]

    receipt = demo.get(f"/api/receipts/{body['charge']['receiptId']}")[1]["receipt"]
    assert receipt["demo"] is True and receipt["amountCents"] == 10_000
    status, verified = _public(demo, "GET", "/public/receipt", receipt["shareToken"])
    assert status == 200 and verified["receipt"]["demo"] is True

    # En el corte sale aparte: no cuenta como dinero cobrado.
    summary = _summary(demo)
    assert (summary["collectedCents"], summary["collectedCount"]) == (0, 0)
    assert (summary["simulatedCents"], summary["simulatedCount"]) == (10_000, 1)
    assert [(p["amountCents"], p["demo"]) for p in summary["payments"]] == [(10_000, True)]

    # El pago quedó guardado con su origen, y el aviso de mostrador lo dice.
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    payments = [item for item in items if item["SK"]["S"].startswith("PAY#")]
    assert [p["source"]["S"] for p in payments] == ["DEMO"]
    assert payments[0]["SK"]["S"].startswith("PAY#DEMO-")
    events = [item for item in items if item["SK"]["S"].startswith("EVT#")]
    assert [e["demo"]["BOOL"] for e in events] == [True]

    # Pagarlo dos veces no hace nada más.
    status, again = demo.post(f"/api/charges/{charge['id']}/simulate-payment")
    assert status == 409 and again["code"] == "CHARGE_NOT_PENDING"
    assert demo.balance(customer_id) == 10_000


def test_el_cliente_simula_su_pago_solo_con_su_enlace_firmado(demo: Api) -> None:
    customer_id, _ = demo.customer_with_debts(9_000)
    other_id = demo.post(
        "/api/customers", {"name": "Chuy Inventado", "phone": "5555550102", "consent": True}
    )[1]["customer"]["id"]
    token = _token(demo, customer_id)
    status, created = _public(
        demo, "POST", "/public/charges", token, {"channel": "QR", "all": True}
    )
    assert status == 201, created
    charge_id = created["charge"]["id"]
    path = f"/public/charges/{charge_id}/simulate"

    assert _public(demo, "POST", path, None, {})[0] == 404
    assert _public(demo, "POST", path, "enlace-inventado", {})[0] == 404
    assert _public(demo, "POST", path, _token(demo, other_id), {})[0] == 404
    assert demo.balance(customer_id) == 9_000

    status, body = _public(demo, "POST", path, token, {})

    assert status == 200, body
    assert body["charge"]["status"] == "PAID"
    assert demo.balance(customer_id) == 0
    status, account = _public(demo, "GET", "/public/account", token)
    assert [r["demo"] for r in account["receipts"]] == [True]
    # Su comprobante completo también lo dice: su pantalla no puede hablar de CoDi.
    status, own = _public(demo, "GET", f"/public/receipts/{body['charge']['receiptId']}", token)
    assert status == 200 and own["receipt"]["demo"] is True


def test_simular_con_el_enlace_cuenta_en_el_mismo_limite_que_crear_un_cobro(demo: Api) -> None:
    from fiado.application.rate_limits import NEW_CHARGES

    customer_id, _ = demo.customer_with_debts(50_000)
    token = _token(demo, customer_id)
    charge = demo.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 1_000, "channel": "QR"}
    )[1]["charge"]
    path = f"/public/charges/{charge['id']}/simulate"
    # Agota el límite de cobros nuevos de este cliente, como si ya hubiera creado cinco.
    from fiado.application.rate_limits import RateLimiter
    from fiado.entrypoints import bootstrap

    limiter = RateLimiter(ledger=bootstrap.ledger(), clock=bootstrap.now)
    for _ in range(NEW_CHARGES.max_calls):
        limiter.hit(customer_id, NEW_CHARGES)

    status, body = _public(demo, "POST", path, token, {})

    assert status == 429, body
    assert demo.balance(customer_id) == 50_000


# --- Solicitud al celular y tope diario ------------------------------------------------------


def test_la_solicitud_al_celular_fuera_de_la_lista_se_rechaza_con_mensaje(demo: Api) -> None:
    customer_id, debts = demo.customer_with_debts(6_000)

    status, body = demo.post("/api/charges", {"debtIds": debts, "channel": "PUSH"})

    assert status == 409 and body["code"] == "DEMO_PUSH_NOT_ALLOWED"
    assert "solo sale a celulares autorizados" in body["message"]
    # Nada quedó apartado y el intento no gastó el tope del día.
    assert demo.debt_statuses(customer_id, debts) == ["OPEN"]
    status, pushed = demo.post(f"/api/customers/{customer_id}/payday/push", token=OWNER)
    assert status in (400, 409) and pushed["code"] != "INTERNAL"
    token = _token(demo, customer_id)
    status, own = _public(demo, "POST", "/public/charges", token, {"channel": "PUSH", "all": True})
    assert status == 409 and own["code"] == "DEMO_PUSH_NOT_ALLOWED"
    assert demo.charge(debts)["status"] == "PENDING"


def test_la_solicitud_sale_a_un_celular_de_la_lista(demo_env, monkeypatch, request) -> None:
    monkeypatch.setenv("DEMO_PUSH_ALLOWLIST", "5555550101, 5555550109")
    demo: Api = request.getfixturevalue("demo")
    _, debts = demo.customer_with_debts(6_000)

    assert demo.charge(debts, channel="PUSH")["status"] == "PENDING"


def test_el_dia_de_pago_automatico_no_manda_solicitudes_fuera_de_la_lista(demo: Api) -> None:
    from fiado.entrypoints import bootstrap

    customer_id, _ = demo.customer_with_debts(6_000)
    actor = bootstrap.paydays  # el mismo caso de uso que dispara el programador
    from datetime import datetime

    today = datetime.fromtimestamp(bootstrap.now(), tz=bootstrap.summaries()._zone)
    moved = bootstrap.ledger().get_customer(customer_id)
    assert moved is not None
    from fiado.demo.seed import OWNER as SEED_OWNER

    seven_days_ago = bootstrap.now() - 7 * 24 * 60 * 60
    from fiado.application.paydays import Paydays

    Paydays(
        ledger=bootstrap.ledger(),
        charges=bootstrap.charges,
        settings=bootstrap.settings(),
        clock=lambda: seven_days_ago,
    ).set_by_store(
        SEED_OWNER,
        customer_id,
        frequency="WEEKLY",
        day=today.isoweekday(),
        auto_push=True,
        consent_confirmed=True,
    )

    report = actor().run()

    assert report.sent == 0 and report.failed == 0
    assert bootstrap.charges().pending_of(customer_id) == []


def test_el_tope_diario_de_cobros_responde_con_un_mensaje_claro(
    demo_env, monkeypatch, request
) -> None:
    monkeypatch.setenv("DEMO_DAILY_CHARGE_LIMIT", "2")
    demo: Api = request.getfixturevalue("demo")
    customer_id, _ = demo.customer_with_debts(30_000)

    def charge() -> tuple[int, dict]:
        return demo.post(
            "/api/charges", {"customerId": customer_id, "amountCents": 1_000, "channel": "QR"}
        )

    first, second = charge(), charge()
    assert (first[0], second[0]) == (201, 201)

    status, body = charge()

    assert status == 429 and body["code"] == "DEMO_DAILY_LIMIT"
    assert "tope de cobros de hoy" in body["message"]
    # Lo ya creado se puede seguir pagando en simulado.
    paid = demo.post(f"/api/charges/{first[1]['charge']['id']}/simulate-payment")
    assert paid[0] == 200 and demo.balance(customer_id) == 29_000


# --- Restablecer -----------------------------------------------------------------------------


def test_restablecer_borra_lo_hecho_y_siembra_la_tienda(demo: Api, dynamodb_table) -> None:
    customer_id, _ = demo.customer_with_debts(77_700)
    path = "/api/demo/reset"

    assert demo.post(path, {"storeId": DEMO_STORE_ID}, EMPLOYEE)[0] == 403
    status, body = demo.post(path, {}, OWNER)
    assert status == 400 and body["code"] == "DEMO_STORE_REQUIRED"
    assert demo.post(path, {"storeId": "tienda-demo"}, OWNER)[0] == 400
    assert demo.balance(customer_id) == 77_700  # nada se borró

    status, body = demo.post(path, {"storeId": DEMO_STORE_ID}, OWNER)

    assert status == 200, body
    assert body["reset"] == {"customers": 6, "debts": 10, "payments": 3}
    customers = demo.get("/api/customers", OWNER)[1]["customers"]
    assert len(customers) == 6 and customer_id not in {c["id"] for c in customers}
    # Solo datos ficticios: «Tienda El Girasol», nombres inventados y celulares 55 0000 01xx.
    assert sorted(c["phone"] for c in customers) == [f"55000001{n:02d}" for n in range(1, 7)]
    by_name = {c["name"].split()[0]: c for c in customers}
    assert by_name["Chela"]["balanceCents"] == 37_500
    # Le toca pagar hoy, pero la siembra nunca autoriza el cobro automático.
    assert by_name["Chela"]["payday"]["autoPush"] is False
    assert by_name["Chela"]["payday"]["autoPushConsentAt"] is None
    assert not any((c["payday"] or {}).get("autoPush") for c in customers)
    assert by_name["Beto"]["balanceCents"] == 30_700  # tres notas y un abono
    assert by_name["Paty"]["balanceCents"] == 0 and by_name["Memo"]["balanceCents"] == 0
    assert by_name["Tona"]["disputedCents"] == 6_000
    assert by_name["Lalo"]["creditLimitCents"] == 50_000
    assert by_name["Lalo"]["nearCreditLimit"] is True

    # Hoy le toca día de pago a un cliente.
    today = demo.get("/api/paydays/today", OWNER)[1]
    assert [entry["customer"]["name"].split()[0] for entry in today["entries"]] == ["Chela"]
    # Hay algo en cada pantalla: una nota en duda, un caso por revisar, lo cobrado hoy.
    assert len(demo.get("/api/disputes", OWNER)[1]["disputes"]) == 1
    tray = demo.get("/api/exceptions", OWNER)[1]
    assert [e["reason"] for e in tray["open"]] == ["AMOUNT_MISMATCH"]
    summary = _summary(demo)
    assert summary["collectedCents"] == 0 and summary["simulatedCents"] == 7_500
    board = demo.get("/api/dashboard", OWNER)[1]
    assert board["owingCustomers"] == 4

    # Todo lo sembrado está marcado como simulado: ni un comprobante dice otra cosa.
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    sources = {i["source"]["S"] for i in items if i["SK"]["S"].startswith("PAY#")}
    assert sources == {"DEMO"}
    receipts = [i for i in items if i.get("entity", {}).get("S") == "Receipt"]
    assert receipts and all(r["demo"]["BOOL"] for r in receipts)

    # Restablecer otra vez deja lo mismo: no se acumula.
    assert demo.post(path, {"storeId": DEMO_STORE_ID}, OWNER)[0] == 200
    assert len(demo.get("/api/customers", OWNER)[1]["customers"]) == 6


def test_el_restablecimiento_nocturno_usa_el_mismo_caso_de_uso(demo: Api) -> None:
    from fiado.entrypoints import demo_reset

    demo.customer_with_debts(1_000)

    result = demo_reset.handler({}, None)

    assert result["customers"] == 6
    assert len(demo.get("/api/customers", OWNER)[1]["customers"]) == 6


def test_restablecer_se_niega_con_cualquier_otro_negocio(demo_env, dynamodb_table) -> None:
    from fiado.demo.reset import DemoPartition, ResetDemo

    client, table = dynamodb_table
    with pytest.raises(DemoStoreMismatch):
        DemoPartition(client=client, table_name=table, store_id="tienda-demo")
    with pytest.raises(DemoStoreMismatch):
        ResetDemo(store_id="tienda-demo", purge=lambda: 0, seed=lambda: None)  # type: ignore[arg-type, return-value]
    calls: list[str] = []
    reset = ResetDemo(
        store_id=DEMO_STORE_ID,
        purge=lambda: calls.append("purge") or 0,
        seed=lambda: calls.append("seed"),  # type: ignore[arg-type, return-value]
    )
    for wrong in ("tienda-demo", "", None, DEMO_STORE_ID.upper()):
        with pytest.raises(DemoStoreMismatch):
            reset.execute(wrong)
    assert calls == []


def test_restablecer_no_toca_lo_de_otro_negocio_en_la_misma_tabla(
    demo: Api, dynamodb_table
) -> None:
    client, table = dynamodb_table
    foreign = {"PK": {"S": "STORE#otra-tienda"}, "SK": {"S": "CUST#ajeno"}}
    client.put_item(TableName=table, Item=foreign)

    assert demo.post("/api/demo/reset", {"storeId": DEMO_STORE_ID}, OWNER)[0] == 200

    assert "Item" in client.get_item(TableName=table, Key=foreign)
    client.delete_item(TableName=table, Key=foreign)


# --- Con DEMO_MODE apagado ---------------------------------------------------------------------


def test_sin_demo_mode_no_existen_las_rutas_de_demostracion(api: Api) -> None:  # noqa: F811
    assert not [route for route in load_routes() if "simulate" in route or "demo" in route]
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    assert api.post(f"/api/charges/{charge['id']}/simulate-payment")[0] == 404
    assert api.post("/api/demo/reset", {"storeId": DEMO_STORE_ID}, OWNER)[0] == 404
    assert _public(api, "POST", f"/public/charges/{charge['id']}/simulate", "x", {})[0] == 404
    assert api.get("/api/me", OWNER)[1]["store"]["demo"] is False
    assert api.balance(customer_id) == 5_000

    # Aunque alguien expusiera la ruta, la Lambda no la tiene registrada.
    from fiado.entrypoints import api as api_module
    from fiado.entrypoints import public

    for module in (api_module, public):
        registered = [route.rule.pattern for route in module.app._static_routes]
        registered += [route.rule.pattern for route in module.app._dynamic_routes]
        assert not [rule for rule in registered if "simulate" in rule or "demo" in rule]


def test_sin_demo_mode_la_tabla_no_acepta_un_pago_de_origen_demo(dynamodb_table, local_env):
    from fiado.entrypoints import bootstrap
    from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox

    client, table = dynamodb_table
    payment = PaymentNotification(
        transaction_id="DEMO-inventado",
        channel=Channel.QR,
        amount_cents=1_000,
        pey_reference="ref-ficticia",
        api_key_id=None,
        date_paid=1_800_000_000,
        store_id=local_env["STORE_ID"],
        charge_id=None,
        demo=True,
    )
    with pytest.raises(DemoSourceNotAllowed):
        bootstrap.payment_recorder().execute([payment], source=PaymentSource.DEMO)
    # Tampoco un pago marcado de demostración que llegue por otro origen.
    for source in (PaymentSource.WEBHOOK, PaymentSource.RECONCILIATION):
        with pytest.raises(DemoSourceNotAllowed):
            bootstrap.payment_recorder().execute([payment], source=source)
    inbox = DynamoDbPaymentInbox(client=client, table_name=table)
    with pytest.raises(DemoSourceNotAllowed):
        inbox.record(
            delivery=None,
            payments=[StoredPayment(store_id=local_env["STORE_ID"], payment=payment)],
            source=PaymentSource.DEMO,
            received_at=1,
            store_id=local_env["STORE_ID"],
        )
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    assert not [item for item in items if item.get("source", {}).get("S") == "DEMO"]


def test_con_demo_mode_y_otro_negocio_la_aplicacion_no_arranca(local_env, monkeypatch) -> None:
    from fiado.entrypoints import bootstrap

    monkeypatch.setenv("DEMO_MODE", "1")
    bootstrap.reset()
    for start in (bootstrap.ledger, bootstrap.payment_recorder, bootstrap.demo_mode):
        with pytest.raises(DemoStoreMismatch):
            start()
    monkeypatch.delenv("DEMO_MODE")
    bootstrap.reset()


# --- «Tienda El Girasol» en una tienda real: seed:jurado ---------------------------------


class _Cognito:
    """El grupo de usuarios de la tienda: una dueña y, si se pide, un empleado."""

    def __init__(self, *, employee: bool = True) -> None:
        self._members = {
            "owner": [("sub-duena-ficticia", "Dueña Ficticia")],
            "employee": [("sub-empleado-ficticio", "Empleado Ficticio")] if employee else [],
        }

    def list_users_in_group(self, *, UserPoolId: str, GroupName: str, Limit: int) -> dict:  # noqa: N803
        return {
            "Users": [
                {
                    "Enabled": True,
                    "Attributes": [{"Name": "sub", "Value": sub}, {"Name": "name", "Value": name}],
                }
                for sub, name in self._members[GroupName]
            ]
        }


def _seed_jurado(local_env, capsys, **cognito) -> tuple[int, str]:
    from fiado.entrypoints import bootstrap
    from fiado.seeding import jurado

    bootstrap.reset()
    code = jurado.main(
        [
            "--user-pool-id",
            "us-east-2_FICTICIO",
            "--table-name",
            local_env["TABLE_NAME"],
            "--store-id",
            local_env["STORE_ID"],
        ],
        cognito=_Cognito(**cognito),
    )
    return code, capsys.readouterr().out


def test_seed_jurado_carga_el_escenario_sin_pagos_y_sin_tocar_lo_que_hay(
    api: Api,  # noqa: F811
    local_env,
    dynamodb_table,
    capsys,
) -> None:
    mine, _ = api.customer_with_debts(12_300)
    client, table = dynamodb_table
    before = {
        (i["PK"]["S"], i["SK"]["S"]): i
        for i in client.scan(TableName=table, ConsistentRead=True)["Items"]
    }

    code, out = _seed_jurado(local_env, capsys)

    assert code == 0, out
    assert "6 clientes y 10 notas nuevas" in out and "ningún pago" in out
    assert "Beto Saldana: cóbrale un abono de $1.00" in out
    assert "Paty Ochoa: cóbrale su nota de $1.00" in out
    customers = api.get("/api/customers", OWNER)[1]["customers"]
    by_name = {c["name"]: c for c in customers}
    assert len(customers) == 7 and api.balance(mine) == 12_300
    assert sorted(c["phone"] for c in customers if c["id"] != mine) == [
        f"55000001{n:02d}" for n in range(1, 7)
    ]
    # Le toca pagar hoy, pero la siembra nunca autoriza el cobro automático.
    assert by_name["Chela Robles"]["payday"]["autoPush"] is False
    assert by_name["Chela Robles"]["payday"]["autoPushConsentAt"] is None
    assert not any((c["payday"] or {}).get("autoPush") for c in customers)
    assert (
        by_name["Beto Saldana"]["balanceCents"] == 45_700
    )  # tres notas, el abono lo cobra la tienda
    assert by_name["Tona Villarreal"]["disputedCents"] == 6_000
    assert by_name["Memo Arellano"]["balanceCents"] == 0  # cerrada por fuera
    assert by_name["Paty Ochoa"]["balanceCents"] == 100
    assert by_name["Lalo Quiroz"]["creditLimitCents"] == 50_000
    assert by_name["Lalo Quiroz"]["nearCreditLimit"] is True
    today = api.get("/api/paydays/today", OWNER)[1]
    assert [entry["customer"]["name"] for entry in today["entries"]] == ["Chela Robles"]

    # Ni un pago, ni un cobro, ni un comprobante: en una tienda real solo nacen de pey.
    after = {
        (i["PK"]["S"], i["SK"]["S"]): i
        for i in client.scan(TableName=table, ConsistentRead=True)["Items"]
    }
    new = [item for key, item in after.items() if key not in before]
    assert not any(i["SK"]["S"].startswith(("PAY#", "CHARGE#")) for i in new)
    assert not any(i.get("entity", {}).get("S") == "Receipt" for i in new)
    # Lo que ya había sigue idéntico.
    assert all(after[key] == item for key, item in before.items())
    # Quedó a nombre de las cuentas reales de la tienda.
    debts = [i for i in new if i.get("entity", {}).get("S") == "Debt"]
    assert {i["createdBy"]["S"] for i in debts} == {"sub-duena-ficticia", "sub-empleado-ficticio"}

    # Correrlo otra vez no duplica nada.
    code, out = _seed_jurado(local_env, capsys)
    assert code == 0 and "0 clientes y 0 notas nuevas" in out
    assert "Ya existían y no se tocaron: Chela Robles" in out
    assert len(api.get("/api/customers", OWNER)[1]["customers"]) == 7


def test_seed_jurado_sin_duena_no_siembra_y_sin_empleado_anota_la_duena(
    api: Api,  # noqa: F811
    local_env,
    dynamodb_table,
    capsys,
) -> None:
    from fiado.seeding import jurado

    class _Vacio(_Cognito):
        def list_users_in_group(self, **_: object) -> dict:
            return {"Users": []}

    code = jurado.main(
        ["--user-pool-id", "us-east-2_FICTICIO", "--table-name", local_env["TABLE_NAME"]],
        cognito=_Vacio(),
    )
    assert code == 2 and "No se sembró nada" in capsys.readouterr().err
    assert api.get("/api/customers", OWNER)[1]["customers"] == []

    code, _ = _seed_jurado(local_env, capsys, employee=False)
    assert code == 0
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    debts = [i for i in items if i.get("entity", {}).get("S") == "Debt"]
    assert {i["createdBy"]["S"] for i in debts} == {"sub-duena-ficticia"}


def test_seed_jurado_no_carga_el_paquete_de_demostracion() -> None:
    import subprocess
    import sys

    probe = (
        "import sys; import fiado.seeding.jurado, fiado.seeding.girasol; "
        "print(any(name.startswith('fiado.demo.') for name in sys.modules))"
    )
    result = subprocess.run(
        [sys.executable, "-c", probe], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "False"
