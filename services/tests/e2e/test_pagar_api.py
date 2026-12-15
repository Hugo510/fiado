"""Pagar desde su celular de punta a punta en local: HTTP, DynamoDB Local y el simulador.

El cliente entra solo con el token de su enlace. Aquí se comprueba contra las
transacciones reales de DynamoDB que tiene un solo cobro propio a la vez, que
los límites cortan y que una falla de pey suelta lo apartado.
"""

import json
import threading
import urllib.error
import urllib.request

import pytest

from fiado.infrastructure.pey_simulator import CALL_LIMIT, PUSH_REJECTED
from tests.e2e.test_fiado_api import OWNER, Api, api, emit, simulator  # noqa: F401
from tests.e2e.test_mi_cuenta_api import _link

pytestmark = pytest.mark.integration


def _call(api: Api, method: str, path: str, token: str, body=None, **headers: str):  # noqa: F811
    request = urllib.request.Request(
        f"{api.base}{path}",
        method=method,
        data=json.dumps(body if body is not None else {}).encode() if method == "POST" else None,
        headers={
            "authorization": f"Bearer {token}",
            **({"content-type": "application/json"} if method == "POST" else {}),
            **headers,
        },
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read()), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), dict(error.headers)


def _pay(api: Api, token: str, body: dict, **headers: str):  # noqa: F811
    return _call(api, "POST", "/public/charges", token, body, **headers)


def _account(api: Api, token: str) -> dict:  # noqa: F811
    status, body, _ = _call(api, "GET", "/public/account", token)
    assert status == 200, body
    return body


def test_el_cliente_paga_una_parte_y_el_mostrador_se_entera(api: Api, emit, capfd) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000, 12_000)
    token = _link(api, customer_id)["token"]
    assert _account(api, token)["minPartialCents"] == 1_000

    status, created, headers = _pay(api, token, {"amountCents": 10_000, "channel": "PUSH"})

    assert status == 201, created
    assert headers["cache-control"] == "no-store"
    charge = created["charge"]
    assert charge == {
        "id": charge["id"],
        "amountCents": 10_000,
        "channel": "PUSH",
        "kind": "PARTIAL",
        "origin": "CUSTOMER",
        "truncated": False,
        "status": "PENDING",
        "createdAt": charge["createdAt"],
        "validUntil": charge["createdAt"] + 600,
        "paidAt": None,
        "receiptId": None,
        "qrString": None,
        "phoneLast4": "0101",
    }
    account = _account(api, token)
    assert account["ownChargeId"] == charge["id"]
    assert account["customer"]["availableCents"] == 10_000
    # La tienda lo ve como cobro en curso, hecho por el cliente.
    seen = api.get(f"/api/charges/{charge['id']}")[1]["charge"]
    assert seen["origin"] == "CUSTOMER"

    assert emit("normal", charge) == ["RECORDED"]

    status, paid, _ = _call(api, "GET", f"/public/charges/{charge['id']}", token)
    assert status == 200 and paid["charge"]["status"] == "PAID" and paid["charge"]["receiptId"]
    account = _account(api, token)
    assert account["ownChargeId"] is None and account["customer"]["balanceCents"] == 10_000
    assert account["receipts"][0]["origin"] == "CUSTOMER"
    [event] = api.get("/api/events?since=2000-01-01T00:00:00Z")[1]["events"]
    assert (event["type"], event["origin"], event["amountCents"]) == (
        "CHARGE_PAID",
        "CUSTOMER",
        10_000,
    )
    assert event["customerName"] == "Lupita Ficticia"

    logged = "".join(capfd.readouterr())
    assert "public_charge_created" in logged and charge["id"] in logged
    for secret in (token, "5555550101", "Lupita", "Ficticia"):
        assert secret not in logged


def test_un_solo_cobro_propio_a_la_vez_y_cancelar_lo_suelta(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    first = _pay(api, token, {"all": True, "channel": "QR"})[1]["charge"]
    assert first["kind"] == "FULL" and first["qrString"]

    # Lo mismo otra vez: el mismo cobro. Algo distinto: 409 con el que está en curso.
    status, same, _ = _pay(api, token, {"all": True, "channel": "QR"})
    assert status == 201 and same["charge"]["id"] == first["id"]
    status, refused, _ = _pay(api, token, {"amountCents": 5_000, "channel": "PUSH"})
    assert status == 409 and refused["code"] == "CHARGE_PENDING"
    assert refused["charge"]["id"] == first["id"] and refused["charge"]["phoneLast4"] == "0101"

    status, cancelled, _ = _call(api, "POST", f"/public/charges/{first['id']}/cancel", token)
    assert status == 200 and cancelled["charge"]["status"] == "CANCELLED"
    account = _account(api, token)
    assert account["ownChargeId"] is None and account["customer"]["availableCents"] == 20_000

    status, second, _ = _pay(api, token, {"amountCents": 5_000, "channel": "PUSH"})
    assert status == 201 and second["charge"]["id"] != first["id"]


def test_dos_pestanas_a_la_vez_crean_un_solo_cobro(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    results: list[tuple[int, dict]] = []

    def tab(cents: int) -> None:
        status, body, _ = _pay(api, token, {"amountCents": cents, "channel": "QR"})
        results.append((status, body))

    threads = [threading.Thread(target=tab, args=(cents,)) for cents in (3_000, 4_000, 5_000)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    created = [body["charge"] for status, body in results if status == 201]
    refused = [body for status, body in results if status == 409]
    assert len(created) == 1 and len(refused) == 2, results
    assert {body["code"] for body in refused} == {"CHARGE_PENDING"}
    account = _account(api, token)
    assert account["ownChargeId"] == created[0]["id"]
    assert account["customer"]["reservedCents"] == created[0]["amountCents"]


def test_doble_toque_con_la_misma_clave(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    key = {"idempotency-key": "clave-ficticia-0001"}

    first = _pay(api, token, {"amountCents": 5_000, "channel": "QR"}, **key)
    second = _pay(api, token, {"amountCents": 5_000, "channel": "QR"}, **key)

    assert first[0] == second[0] == 201
    assert first[1]["charge"]["id"] == second[1]["charge"]["id"]
    assert _account(api, token)["customer"]["reservedCents"] == 5_000


def test_lo_que_no_se_puede_pedir_por_http(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(20_000)
    other_id, _ = api.customer_with_debts(9_000)
    token = _link(api, customer_id)["token"]
    theirs = _pay(api, _link(api, other_id)["token"], {"all": True, "channel": "QR"})[1]["charge"]

    assert _pay(api, token, {"all": True, "channel": "LINK"})[1]["code"] == "INVALID_CHANNEL"
    assert _pay(api, token, {"channel": "QR"})[1]["code"] == "INVALID_CHARGE_TARGET"
    assert _pay(api, token, {"amountCents": 500, "channel": "QR"})[1]["code"] == (
        "AMOUNT_BELOW_MINIMUM"
    )
    status, body, _ = _pay(api, "token-inventado", {"all": True, "channel": "QR"})
    assert (status, body["code"]) == (404, "LINK_INVALID")
    for method, path in (
        ("GET", f"/public/charges/{theirs['id']}"),
        ("POST", f"/public/charges/{theirs['id']}/verify"),
        ("POST", f"/public/charges/{theirs['id']}/cancel"),
    ):
        status, body, _ = _call(api, method, path, token)
        assert (status, body["code"]) == (404, "CHARGE_NOT_FOUND")
    assert api.charge_status(theirs["id"]) == "PENDING"


def test_ya_pague_revisar_sin_aviso_de_pey(api: Api, simulator, dynamodb_table) -> None:  # noqa: F811
    from tests.e2e.test_fiado_api import _reference

    customer_id, _ = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    charge = _pay(api, token, {"amountCents": 5_000, "channel": "QR"})[1]["charge"]
    simulator.pay(_reference(dynamodb_table, charge["id"]))  # pagó; el aviso nunca llegó

    status, checked, _ = _call(api, "POST", f"/public/charges/{charge['id']}/verify", token)

    assert status == 200 and checked["charge"]["status"] == "PAID"
    assert api.balance(customer_id) == 15_000


@pytest.mark.parametrize(
    ("fault", "status", "code"),
    [(PUSH_REJECTED, 502, "PAYMENTS_UNAVAILABLE"), (CALL_LIMIT, 503, "PAYMENTS_BUSY")],
)
def test_si_pey_falla_se_suelta_lo_apartado(
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    fault: str,
    status: int,
    code: str,
) -> None:
    customer_id, _ = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    simulator.arm(fault)

    got, body, headers = _pay(api, token, {"amountCents": 5_000, "channel": "PUSH"})

    assert (got, body["code"]) == (status, code)
    if status == 503:
        assert headers["retry-after"] == "60" and body["retryAfterSeconds"] == 60
    account = _account(api, token)
    assert account["ownChargeId"] is None and account["customer"]["reservedCents"] == 0
    # Con código QR sí puede.
    assert _pay(api, token, {"amountCents": 5_000, "channel": "QR"})[0] == 201


def test_el_limite_de_cobros_nuevos_corta_con_429(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(90_000)
    token = _link(api, customer_id)["token"]
    for _ in range(5):
        charge = _pay(api, token, {"amountCents": 5_000, "channel": "QR"})[1]["charge"]
        assert _call(api, "POST", f"/public/charges/{charge['id']}/cancel", token)[0] == 200

    status, body, headers = _pay(api, token, {"amountCents": 5_000, "channel": "QR"})

    assert (status, body["code"]) == (429, "RATE_LIMITED")
    assert int(headers["retry-after"]) == body["retryAfterSeconds"] > 0
    assert api.get(f"/api/customers/{customer_id}/debts", OWNER)[1]["pendingCharges"] == []


def test_si_pey_niega_la_consulta_verificar_lo_dice_claro_y_el_aviso_salda_igual(
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    emit,  # noqa: F811
    dynamodb_table,
) -> None:
    """Un 403 de pey al consultar no deja errores crudos ni cambia el cobro."""
    from fiado.infrastructure.pey_simulator import QUERY_FORBIDDEN

    customer_id, debts = api.customer_with_debts(20_000)
    token = _link(api, customer_id)["token"]
    own = _pay(api, token, {"amountCents": 5_000, "channel": "QR"})[1]["charge"]

    simulator.arm(QUERY_FORBIDDEN)
    status, body, _ = _call(api, "POST", f"/public/charges/{own['id']}/verify", token)
    assert status == 502
    assert body == {
        "code": "PAYMENT_NOT_CONFIRMED",
        "message": (
            "No pudimos confirmar tu pago con pey. Si ya pagaste, espera: el aviso llega solo."
        ),
    }

    simulator.arm(QUERY_FORBIDDEN)
    status, body = api.post(f"/api/charges/{own['id']}/verify")
    assert status == 502
    assert body == {
        "code": "PAYMENT_NOT_CONFIRMED",
        "message": "No pudimos confirmar el pago con pey. Si ya pagó, espera el aviso: llega solo.",
    }
    assert api.charge_status(own["id"]) == "PENDING"

    # El aviso de pey no depende de la consulta: salda como siempre.
    charge = api.get(f"/api/charges/{own['id']}")[1]["charge"]
    assert emit("normal", charge) == ["RECORDED"]
    assert api.charge_status(own["id"]) == "PAID"
    assert api.balance(customer_id) == 15_000
