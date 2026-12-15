"""La API del fiado de punta a punta en local: HTTP, DynamoDB Local y el simulador de pey.

Recorre lo mismo que hará la aplicación web: alta de cliente, fiado, cobro,
aviso firmado de pey y aviso en mostrador, con los dos roles. Los seis casos de
la tabla de excepciones se reproducen contra las transacciones reales de DynamoDB.
"""

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote

import pytest

from fiado.infrastructure.pey_simulator import SimulatedPeyGateway
from fiado_local.emit import build_deliveries, send
from fiado_local.server import create_server
from tests.fakes import FAKE_WEBHOOK_SECRET

pytestmark = pytest.mark.integration
OWNER, EMPLOYEE = "dev-owner", "dev-employee"


class Api:
    def __init__(self, base: str) -> None:
        self.base = base

    def call(self, method: str, path: str, token: str | None, body=None, headers=None):
        request = urllib.request.Request(
            f"{self.base}{path}",
            method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={
                **({"authorization": f"Bearer {token}"} if token else {}),
                **({"content-type": "application/json"} if body is not None else {}),
                **(headers or {}),
            },
        )
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def get(self, path: str, token: str | None = EMPLOYEE):
        return self.call("GET", path, token)

    def post(self, path: str, body=None, token: str | None = EMPLOYEE, **headers: str):
        return self.call("POST", path, token, body if body is not None else {}, headers)

    def customer_with_debts(self, *amounts: int) -> tuple[str, list[str]]:
        status, created = self.post(
            "/api/customers", {"name": "Lupita Ficticia", "phone": "5555550101", "consent": True}
        )
        assert status == 201, created
        customer_id = created["customer"]["id"]
        debts = []
        for number, amount in enumerate(amounts, start=1):
            status, body = self.post(
                "/api/debts",
                {"customerId": customer_id, "concept": f"Nota {number}", "amountCents": amount},
            )
            assert status == 201, body
            debts.append(body["debt"]["id"])
        return customer_id, debts

    def charge(self, debt_ids: list[str], channel: str = "QR", **headers: str) -> dict:
        status, body = self.post(
            "/api/charges", {"debtIds": debt_ids, "channel": channel}, **headers
        )
        assert status == 201, body
        return body["charge"]

    def balance(self, customer_id: str) -> int:
        _, body = self.get("/api/customers", OWNER)
        return next(c["balanceCents"] for c in body["customers"] if c["id"] == customer_id)

    def debt_statuses(self, customer_id: str, debt_ids: list[str] | None = None) -> list[str]:
        """Estados de las deudas, en el orden de `debt_ids` si se da."""
        _, body = self.get(f"/api/customers/{customer_id}/debts", OWNER)
        by_id = {debt["id"]: debt["status"] for debt in body["debts"]}
        return [by_id[debt_id] for debt_id in debt_ids or by_id]

    def charge_status(self, charge_id: str) -> str:
        return self.get(f"/api/charges/{charge_id}")[1]["charge"]["status"]


@pytest.fixture
def api(dynamodb_table, local_env) -> Api:
    server = create_server(port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield Api(f"http://127.0.0.1:{server.server_address[1]}")
    server.shutdown()
    server.server_close()


@pytest.fixture
def simulator(local_env) -> SimulatedPeyGateway:
    import time

    return SimulatedPeyGateway(
        state_path=Path(local_env["PEY_SIMULATOR_STATE"]), clock=lambda: int(time.time())
    )


@pytest.fixture
def emit(api, simulator, dynamodb_table):
    """Envía por HTTP los avisos firmados de un caso, sobre un cobro ya creado."""

    def _emit(case: str, charge: dict, **kwargs) -> list[str]:
        reference = _reference(dynamodb_table, charge["id"])
        deliveries = build_deliveries(
            case,
            simulator=simulator,
            secret=FAKE_WEBHOOK_SECRET,
            store_id="tienda-demo",
            reference=reference,
            event={"QR": "qr", "PUSH": "pn", "LINK": "link"}[charge["channel"]],
            amount_cents=charge["amountCents"],
            **kwargs,
        )
        sent = [send(delivery, f"{api.base}/webhooks/pey") for delivery in deliveries]
        return [json.loads(item.body)["status"] for item in sent]

    return _emit


def _items(dynamodb_table, prefix: str) -> list[dict]:
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    return [item for item in items if item["SK"]["S"].startswith(prefix)]


def _paid_events(dynamodb_table) -> list[dict]:
    """Avisos de pagos aplicados; un caso «Por revisar» deja su propio aviso, que no es un pago."""
    return [e for e in _items(dynamodb_table, "EVT#") if e["type"]["S"] != "PAYMENT_HELD"]


def _reference(dynamodb_table, charge_id: str) -> str:
    [charge] = [c for c in _items(dynamodb_table, "CHARGE#") if c["chargeId"]["S"] == charge_id]
    return charge["peyReference"]["S"]


def _reasons(dynamodb_table) -> list[str]:
    return sorted(item["reason"]["S"] for item in _items(dynamodb_table, "EXC#"))


# --- Identidad y roles -------------------------------------------------------------


def test_las_rutas_del_fiado_piden_usuario_y_dicen_quien_es(api: Api) -> None:
    assert api.get("/api/me", None)[0] == 401
    assert api.get("/api/customers", "token-inventado")[0] == 401
    assert api.get("/api/me", OWNER) == (
        200,
        {
            "user": {"id": "dev-owner", "email": "duena@fiado.example", "role": "owner"},
            "store": {
                "id": "tienda-demo",
                "name": "Mi negocio",
                "minPartialCents": 1_000,
                "paymentLinkEnabled": False,
                "bankAccount": None,
                "creditLimitsEnabled": True,
                "demo": False,
            },
        },
    )
    assert api.get("/api/me", EMPLOYEE)[1]["user"]["role"] == "employee"


def test_el_empleado_ve_el_saldo_de_cada_cliente_pero_no_celulares_ni_el_corte(api: Api) -> None:
    customer_id, _ = api.customer_with_debts(4_550, 10_500)

    [as_employee] = api.get("/api/customers", EMPLOYEE)[1]["customers"]
    [as_owner] = api.get("/api/customers", OWNER)[1]["customers"]

    assert as_employee == {
        "id": customer_id,
        "name": "Lupita Ficticia",
        "phoneMasked": "••• ••• 0101",
        "examplePhone": False,
        "owes": True,
        "balanceCents": 15_050,
        "reservedCents": 0,
        "availableCents": 15_050,
        "disputedCents": 0,
        "disputedCount": 0,
        "payday": None,
        "creditLimitCents": None,
        "creditAvailableCents": None,
        "nearCreditLimit": False,
    }
    assert (as_owner["balanceCents"], as_owner["phone"]) == (15_050, "5555550101")
    employee_view = json.dumps(api.get(f"/api/customers/{customer_id}/debts", EMPLOYEE)[1])
    assert '"balanceCents": 15050' in employee_view and "5555550101" not in employee_view
    # Las sumas de varios clientes siguen siendo solo del dueño.
    assert api.get("/api/summary", EMPLOYEE)[0] == 403


def test_errores_con_codigo_estable_y_mensaje_legible(api: Api) -> None:
    customer_id, [debt_id] = api.customer_with_debts(1_000)
    cases = [
        (api.post("/api/customers", {"name": "Ana Ficticia", "phone": "123", "consent": True}),
         400, "INVALID_PHONE"),
        (api.post("/api/customers", {"name": "Ana Ficticia", "phone": "5555550102"}),
         400, "CONSENT_REQUIRED"),
        (api.post("/api/debts", {"customerId": customer_id, "concept": "Pan", "amountCents": 10.5}),
         400, "INVALID_AMOUNT"),
        (api.post("/api/debts", {"customerId": "no-existe", "concept": "Pan", "amountCents": 10}),
         404, "CUSTOMER_NOT_FOUND"),
        (api.post(f"/api/debts/{debt_id}/cancel", token=EMPLOYEE), 403, "FORBIDDEN"),
        (api.post("/api/charges", {"debtIds": [debt_id], "channel": "EFECTIVO"}),
         400, "INVALID_CHANNEL"),
        (api.post("/api/charges", {"debtIds": [debt_id], "channel": "LINK"}),
         409, "CHANNEL_UNAVAILABLE"),
        (api.get("/api/charges/no-existe"), 404, "CHARGE_NOT_FOUND"),
        (api.get("/api/customers/no-existe/debts"), 404, "CUSTOMER_NOT_FOUND"),
    ]  # fmt: skip
    for (status, body), expected_status, code in cases:
        assert (status, body["code"]) == (expected_status, code), body
        assert body["message"] and "Traceback" not in body["message"]


# --- Anotar, cobrar y saldar -------------------------------------------------------


@pytest.mark.parametrize("channel", ["QR", "PUSH"])
def test_anotar_cobrar_y_saldar_con_aviso_en_mostrador(api: Api, emit, channel: str) -> None:
    customer_id, debts = api.customer_with_debts(4_550, 10_500)
    cursor = api.get("/api/events")[1]["cursor"]

    charge = api.charge(debts, channel)
    assert (charge["status"], charge["amountCents"]) == ("PENDING", 15_050)
    assert bool(charge["qrString"]) is (channel == "QR")
    assert api.debt_statuses(customer_id) == ["OPEN", "OPEN"]
    assert api.get(f"/api/events?since={cursor}")[1]["events"] == []

    assert emit("normal", charge) == ["RECORDED"]

    assert api.charge_status(charge["id"]) == "PAID"
    assert api.debt_statuses(customer_id) == ["PAID", "PAID"]
    assert api.balance(customer_id) == 0
    news = api.get(f"/api/events?since={cursor}", EMPLOYEE)[1]
    [event] = news["events"]
    assert (event["type"], event["customerName"], event["chargeId"]) == (
        "CHARGE_PAID",
        "Lupita Ficticia",
        charge["id"],
    )
    again = api.get(f"/api/events?since={quote(news['cursor'])}")[1]
    assert (again["events"], again["cursor"]) == ([], news["cursor"]), "no se repite"
    [as_employee] = api.get("/api/customers", EMPLOYEE)[1]["customers"]
    assert as_employee["owes"] is False


def test_sin_aviso_verificar_pago_salda(api: Api, simulator, dynamodb_table) -> None:
    customer_id, debts = api.customer_with_debts(2_500)
    charge = api.charge(debts)
    simulator.pay(_reference(dynamodb_table, charge["id"]))

    status, body = api.post(f"/api/charges/{charge['id']}/verify")

    assert (status, body["charge"]["status"]) == (200, "PAID")
    assert api.balance(customer_id) == 0
    assert api.post(f"/api/charges/{charge['id']}/verify")[1]["charge"]["status"] == "PAID"
    assert len(_items(dynamodb_table, "PAY#")) == 1


def test_doble_toque_no_crea_dos_cobros(api: Api, dynamodb_table) -> None:
    _, debts = api.customer_with_debts(2_500)
    key = {"idempotency-key": "toque-ficticio-0001"}

    first = api.charge(debts, **key)
    second = api.charge(debts, **key)

    assert second["id"] == first["id"]
    assert len(_items(dynamodb_table, "CHARGE#")) == 1
    status, body = api.post("/api/charges", {"debtIds": debts, "channel": "QR"})
    assert (status, body["code"]) == (409, "DEBT_NOT_OPEN"), "sin la clave, la deuda está tomada"


def test_el_dueno_cancela_una_deuda_abierta_y_baja_el_saldo(api: Api) -> None:
    customer_id, [first, second] = api.customer_with_debts(1_000, 2_000)

    status, body = api.post(f"/api/debts/{first}/cancel", token=OWNER)

    assert (status, body["debt"]["status"]) == (200, "CANCELLED")
    assert api.balance(customer_id) == 2_000
    assert api.post(f"/api/debts/{first}/cancel", token=OWNER)[0] == 409
    api.charge([second])
    assert api.post(f"/api/debts/{second}/cancel", token=OWNER)[0] == 409, "se está cobrando"
    assert api.balance(customer_id) == 2_000


def test_corte_del_dia_solo_para_el_dueno(api: Api, emit) -> None:
    customer_id, debts = api.customer_with_debts(4_550, 10_500)
    charge = api.charge(debts[:1])
    emit("second-payment", charge)  # el segundo es un pago adicional: baja la otra nota
    emit("wrong-amount", api.charge(debts[1:]))  # no salda nada: espera en la bandeja

    assert api.get("/api/summary", EMPLOYEE)[0] == 403
    status, day = api.get("/api/summary", OWNER)

    assert status == 200 and day["isToday"]
    assert (day["collectedCents"], day["collectedCount"]) == (9_100, 2)
    assert day["collectedByOrigin"] == {"COUNTER": 9_100, "CUSTOMER": 0, "PAYDAY": 0}
    assert day["partialCount"] == 2
    assert (day["exceptionCents"], day["exceptionCount"]) == (6_050, 1)
    assert (day["notedCents"], day["outstandingCents"], day["owingCustomers"]) == (
        15_050,
        5_950,
        1,
    )
    settled = [payment for payment in day["payments"] if payment["settled"]]
    [unsettled] = [payment for payment in day["payments"] if not payment["settled"]]
    assert {payment["customerName"] for payment in settled} == {"Lupita"}
    assert unsettled["exceptionReason"] == "AMOUNT_MISMATCH"
    # El corte cuadra con la suma de los comprobantes del día.
    receipts = api.get(f"/api/customers/{customer_id}/receipts")[1]["receipts"]
    assert sum(r["amountCents"] for r in receipts) == day["collectedCents"]
    assert {r["folio"] for r in receipts} == {payment["folio"] for payment in settled}
    assert api.get("/api/summary?date=2020-01-01", OWNER)[1]["payments"] == []
    assert api.get("/api/summary?date=ayer", OWNER)[0] == 400


# --- Los seis casos de la tabla de excepciones -------------------------------------


def test_caso_1_aviso_repetido_no_tiene_efecto(api: Api, emit, dynamodb_table) -> None:
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    assert emit("duplicate", charge) == ["RECORDED", "DUPLICATE"]

    assert api.balance(customer_id) == 0
    assert len(_items(dynamodb_table, "PAY#")) == 1
    assert len(_paid_events(dynamodb_table)) == 1
    assert _reasons(dynamodb_table) == []


def test_caso_2_segundo_pago_mayor_a_lo_disponible_abre_excepcion_y_ninguna_deuda_cambia(
    api: Api, emit, dynamodb_table
) -> None:
    customer_id, debts = api.customer_with_debts(5_000, 700)
    charge = api.charge(debts[:1])

    assert emit("second-payment", charge) == ["RECORDED", "RECORDED"]

    assert len(_items(dynamodb_table, "PAY#")) == 2
    assert _reasons(dynamodb_table) == ["OVERPAYMENT"], "debe $7.00 y llegaron otros $50.00"
    [exception] = _items(dynamodb_table, "EXC#")
    assert exception["chargeId"] == {"S": charge["id"]}
    assert exception["amountCents"] == {"N": "5000"}
    assert api.debt_statuses(customer_id, debts) == ["PAID", "OPEN"]
    assert api.balance(customer_id) == 700, "el saldo bajó una sola vez"
    assert len(_paid_events(dynamodb_table)) == 1


def test_caso_3_monto_distinto_deja_el_cobro_pendiente(api: Api, emit, dynamodb_table) -> None:
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    assert emit("wrong-amount", charge) == ["RECORDED"]

    [payment] = _items(dynamodb_table, "PAY#")
    assert payment["amountCents"] == {"N": "5100"}
    assert _reasons(dynamodb_table) == ["AMOUNT_MISMATCH"]
    assert api.charge_status(charge["id"]) == "PENDING"
    assert api.debt_statuses(customer_id) == ["OPEN"]
    assert api.balance(customer_id) == 5_000


def test_caso_4_cobro_inexistente_y_pago_tardio_de_un_cobro_vencido(
    api: Api, emit, dynamodb_table
) -> None:
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    # Inexistente: el aviso trae una referencia y un chargeId que nadie creó.
    assert emit("unknown-charge", charge) == ["RECORDED"]
    assert _reasons(dynamodb_table) == ["NO_ACTIVE_CHARGE"]

    # Vencido: el cobro se marca vencido y después llega su pago.
    client, table = dynamodb_table
    client.update_item(
        TableName=table,
        Key={"PK": {"S": "STORE#tienda-demo"}, "SK": {"S": f"CHARGE#{charge['id']}"}},
        UpdateExpression="SET validUntil = :past",
        ExpressionAttributeValues={":past": {"N": "1000"}},
    )
    assert api.charge_status(charge["id"]) == "EXPIRED"
    assert api.debt_statuses(customer_id) == ["OPEN"], "la deuda vuelve a estar abierta"
    assert emit("late-payment", charge) == ["RECORDED"]

    # Pago tardío: el cobro sigue vencido, pero el dinero baja la nota del cliente.
    assert _reasons(dynamodb_table) == ["NO_ACTIVE_CHARGE"]
    assert len(_items(dynamodb_table, "PAY#")) == 2
    assert api.debt_statuses(customer_id) == ["PAID"] and api.balance(customer_id) == 0
    assert api.charge_status(charge["id"]) == "EXPIRED"
    [receipt] = api.get(f"/api/customers/{customer_id}/receipts")[1]["receipts"]
    assert (receipt["appliedAs"], receipt["late"], receipt["amountCents"]) == ("LATE", True, 5_000)
    [event] = _paid_events(dynamodb_table)
    assert event["type"] == {"S": "LATE_PAYMENT_APPLIED"}


def test_caso_5_api_key_ajena_no_salda(api: Api, emit, dynamodb_table) -> None:
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    assert emit("foreign-api-key", charge) == ["RECORDED"]

    assert _reasons(dynamodb_table) == ["FOREIGN_API_KEY"]
    assert api.charge_status(charge["id"]) == "PENDING"
    assert api.balance(customer_id) == 5_000


def test_caso_6_firma_invalida_no_guarda_nada(api: Api, emit, dynamodb_table) -> None:
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)

    assert emit("invalid-signature", charge) == ["INVALID_SIGNATURE"]

    assert _items(dynamodb_table, "PAY#") == [] and _items(dynamodb_table, "WH#") == []
    assert _reasons(dynamodb_table) == []
    assert api.charge_status(charge["id"]) == "PENDING"
    assert api.balance(customer_id) == 5_000


def test_dos_avisos_simultaneos_del_mismo_cobro_saldan_una_sola_vez(
    api: Api, simulator, dynamodb_table
) -> None:
    """Dos pagos distintos del mismo QR llegan a la vez: uno salda y el otro, que ya
    no tiene a qué aplicarse, va a «Por revisar»."""
    customer_id, debts = api.customer_with_debts(5_000)
    charge = api.charge(debts)
    reference = _reference(dynamodb_table, charge["id"])
    deliveries = build_deliveries(
        "second-payment",
        simulator=simulator,
        secret=FAKE_WEBHOOK_SECRET,
        store_id="tienda-demo",
        reference=reference,
    )
    results: list[int] = []
    threads = [
        threading.Thread(
            target=lambda d=d: results.append(send(d, f"{api.base}/webhooks/pey").status)
        )
        for d in deliveries
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert results == [200, 200]
    assert len(_items(dynamodb_table, "PAY#")) == 2
    assert _reasons(dynamodb_table) == ["OVERPAYMENT"]
    assert api.balance(customer_id) == 0
    assert len(_paid_events(dynamodb_table)) == 1


# --- Abonos ------------------------------------------------------------------------


def _account(api: Api, customer_id: str, token: str = OWNER) -> dict:
    return api.get(f"/api/customers/{customer_id}/debts", token)[1]


def test_cobrar_una_parte_por_la_api_baja_primero_la_nota_mas_vieja(api: Api, emit) -> None:
    customer_id, [old, new] = api.customer_with_debts(8_000, 12_000)

    status, body = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 10_000, "channel": "QR"}
    )

    assert status == 201, body
    charge = body["charge"]
    assert (charge["amountCents"], charge["kind"], charge["origin"]) == (
        10_000, "PARTIAL", "COUNTER",
    )  # fmt: skip
    assert charge["truncated"] is False
    assert {a["debtId"]: a["cents"] for a in charge["allocations"]} == {old: 8_000, new: 2_000}
    account = _account(api, customer_id, EMPLOYEE)
    assert (account["customer"]["balanceCents"], account["customer"]["availableCents"]) == (
        20_000, 10_000,
    )  # fmt: skip
    assert [pending["id"] for pending in account["pendingCharges"]] == [charge["id"]]

    assert emit("normal", charge) == ["RECORDED"]

    account = _account(api, customer_id)
    by_status = sorted((d["status"], d["paidCents"], d["remainingCents"]) for d in account["debts"])
    assert by_status == [("OPEN", 2_000, 10_000), ("PAID", 8_000, 0)]
    assert account["pendingCharges"] == []
    assert (account["customer"]["balanceCents"], account["customer"]["reservedCents"]) == (
        10_000, 0,
    )  # fmt: skip


def test_cancelar_un_cobro_por_la_api_suelta_lo_apartado(api: Api) -> None:
    customer_id, _ = api.customer_with_debts(8_000, 12_000)
    charge = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 5_000, "channel": "PUSH"}
    )[1]["charge"]

    status, body = api.post(f"/api/charges/{charge['id']}/cancel")
    again, _ = api.post(f"/api/charges/{charge['id']}/cancel")

    assert (status, body["charge"]["status"], again) == (200, "CANCELLED", 200)
    account = _account(api, customer_id)
    assert account["customer"]["availableCents"] == 20_000 and account["pendingCharges"] == []
    assert api.post("/api/charges/no-existe/cancel")[0] == 404


def test_perdonar_el_resto_por_la_api_es_solo_del_dueno(api: Api, emit) -> None:
    customer_id, [debt_id] = api.customer_with_debts(8_000)
    charge = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 3_000, "channel": "QR"}
    )[1]["charge"]
    assert emit("normal", charge) == ["RECORDED"]

    denied, _ = api.post(f"/api/debts/{debt_id}/forgive", token=EMPLOYEE)
    status, body = api.post(f"/api/debts/{debt_id}/forgive", token=OWNER)
    again, conflict = api.post(f"/api/debts/{debt_id}/forgive", token=OWNER)

    assert (denied, status, again, conflict["code"]) == (403, 200, 409, "DEBT_NOT_OPEN")
    assert (body["debt"]["status"], body["debt"]["forgivenCents"], body["debt"]["paidCents"]) == (
        "FORGIVEN", 5_000, 3_000,
    )  # fmt: skip
    assert api.balance(customer_id) == 0
    summary = api.get("/api/summary", OWNER)[1]
    assert summary["collectedCents"] == 3_000, "lo perdonado no cuenta como cobrado"


def test_errores_de_un_abono_con_codigo_estable(api: Api) -> None:
    customer_id, [debt_id] = api.customer_with_debts(5_000)

    def charge(**body):
        return api.post("/api/charges", {"channel": "QR", **body})

    cases = [
        (charge(customerId=customer_id, amountCents=999), 400, "AMOUNT_BELOW_MINIMUM"),
        (charge(customerId=customer_id, amountCents=5_001), 400, "AMOUNT_ABOVE_AVAILABLE"),
        (charge(customerId=customer_id, amountCents=10.5), 400, "INVALID_AMOUNT"),
        (charge(customerId="no-existe", amountCents=1_000), 404, "CUSTOMER_NOT_FOUND"),
        (charge(), 400, "INVALID_CHARGE_TARGET"),
        (
            charge(customerId=customer_id, amountCents=1_000, debtIds=[debt_id]),
            400,
            "INVALID_CHARGE_TARGET",
        ),
        (api.post(f"/api/debts/{debt_id}/forgive", token=OWNER), 409, "DEBT_NOT_PARTLY_PAID"),
    ]
    for (status, body), expected_status, code in cases:
        assert (status, body["code"]) == (expected_status, code), body
    assert charge(customerId=customer_id, amountCents=5_000)[0] == 201
    assert charge(customerId=customer_id, amountCents=1_000)[1]["code"] == "NOTHING_AVAILABLE"


# --- Comprobantes ------------------------------------------------------------------


def test_un_pago_saldado_deja_un_comprobante_que_se_encuentra_por_folio(api: Api, emit) -> None:
    customer_id, [old, new] = api.customer_with_debts(8_000, 12_000)
    charge = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 10_000, "channel": "QR"}
    )[1]["charge"]
    assert emit("normal", charge) == ["RECORDED"]

    paid = api.get(f"/api/charges/{charge['id']}")[1]["charge"]
    status, body = api.get(f"/api/receipts/{paid['receiptId']}")

    assert status == 200, body
    receipt = body["receipt"]
    assert receipt["storeName"] == "Mi negocio" and receipt["customerFirstName"] == "Lupita"
    assert (receipt["amountCents"], receipt["balanceAfterCents"]) == (10_000, 10_000)
    assert (receipt["channel"], receipt["origin"], receipt["kind"]) == ("QR", "COUNTER", "PARTIAL")
    assert (receipt["appliedAs"], receipt["late"]) == ("CHARGE", False)
    assert [(line["debtId"], line["concept"], line["cents"]) for line in receipt["lines"]] == [
        (old, "Nota 1", 8_000),
        (new, "Nota 2", 2_000),
    ]
    folio = receipt["folio"]
    assert len(folio) == 11 and folio.startswith("F-")

    # El folio se puede teclear en minúsculas, sin guiones o sin la F: es el mismo.
    for typed in (folio, folio.lower(), folio.replace("-", ""), folio[2:].replace("-", " ")):
        status, found = api.get(f"/api/receipts?folio={quote(typed)}", OWNER)
        assert status == 200 and found["receipt"]["id"] == receipt["id"], typed
    [event] = api.get("/api/events?since=2000-01-01T00:00:00Z")[1]["events"]
    assert (event["receiptId"], event["origin"]) == (receipt["id"], "COUNTER")
    # El comprobante no lleva el nombre completo ni el celular del cliente.
    assert "Ficticia" not in json.dumps(receipt) and "5555550101" not in json.dumps(receipt)


def test_un_folio_inventado_no_existe_y_uno_mal_escrito_se_rechaza(api: Api) -> None:
    status, body = api.get("/api/receipts?folio=F-2222-2222")
    assert (status, body["code"]) == (404, "RECEIPT_NOT_FOUND")
    assert "Puede ser falso" in body["message"]

    for bad in ("", "F-123", "F-0000-0000", "F-IIII-OOOO", "x" * 300):
        status, body = api.get(f"/api/receipts?folio={quote(bad)}")
        assert (status, body["code"]) == (400, "INVALID_FOLIO"), bad
    assert api.get("/api/receipts")[1]["code"] == "INVALID_FOLIO"
    assert api.get("/api/receipts/no-existe")[1]["code"] == "RECEIPT_NOT_FOUND"
    assert api.get("/api/receipts/F-2222-2222", None)[0] == 401


def test_los_comprobantes_de_un_cliente_se_piden_por_paginas(api: Api, emit) -> None:
    customer_id, _ = api.customer_with_debts(60_000)
    other_id, _ = api.customer_with_debts(5_000)
    for _ in range(22):
        charge = api.post(
            "/api/charges", {"customerId": customer_id, "amountCents": 1_000, "channel": "QR"}
        )[1]["charge"]
        assert emit("normal", charge) == ["RECORDED"]

    first = api.get(f"/api/customers/{customer_id}/receipts")[1]
    second = api.get(f"/api/customers/{customer_id}/receipts?cursor={quote(first['nextCursor'])}")[
        1
    ]

    assert (len(first["receipts"]), len(second["receipts"])) == (20, 2)
    assert second["nextCursor"] is None
    ids = [r["id"] for r in first["receipts"] + second["receipts"]]
    assert len(set(ids)) == 22
    assert api.get(f"/api/customers/{other_id}/receipts")[1] == {"receipts": [], "nextCursor": None}
    assert api.get("/api/customers/no-existe/receipts")[1]["code"] == "CUSTOMER_NOT_FOUND"
    assert api.get(f"/api/customers/{customer_id}/receipts?cursor=EXC%23x")[0] == 400
