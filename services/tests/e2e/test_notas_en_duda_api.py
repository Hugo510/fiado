"""«No reconozco esta nota» de punta a punta en local: HTTP, DynamoDB Local y el simulador.

El cliente marca con el token de su enlace; la tienda ve el aviso, la lista y
resuelve con su sesión. Al terminar cada caso corre el verificador del invariante.
"""

import json
import urllib.error
import urllib.request

import pytest

from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api, emit, simulator  # noqa: F401
from tests.e2e.test_mi_cuenta_api import INVALID, _link, _pay_part, _public

pytestmark = pytest.mark.integration


def _send(api: Api, method: str, path: str, token: str | None, body=None):  # noqa: F811
    request = urllib.request.Request(
        f"{api.base}{path}",
        method=method,
        data=json.dumps(body if body is not None else {}).encode(),
        headers={
            "content-type": "application/json",
            **({"authorization": f"Bearer {token}"} if token else {}),
        },
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read()), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), dict(error.headers)


def _dispute(api: Api, token: str, debt_id: str, reason: str = "NOT_ME"):  # noqa: F811
    return _send(api, "POST", f"/public/debts/{debt_id}/dispute", token, {"reason": reason})


def _customer(api: Api, customer_id: str, who: str = OWNER) -> dict:  # noqa: F811
    return next(c for c in api.get("/api/customers", who)[1]["customers"] if c["id"] == customer_id)


def test_el_cliente_marca_una_nota_y_la_tienda_la_resuelve(api: Api, emit, capfd) -> None:  # noqa: F811
    customer_id, (old, new) = api.customer_with_debts(9_000, 12_000)
    token = _link(api, customer_id)["token"]
    cursor = api.get("/api/events")[1]["cursor"]

    status, body, headers = _dispute(api, token, old, "WRONG_AMOUNT")

    assert status == 201, body
    assert headers["cache-control"] == "no-store"
    assert body["debt"]["dispute"] == {"open": True, "reason": "WRONG_AMOUNT", "resolution": None}
    assert set(body["debt"]) == {
        "id", "concept", "createdAt", "amountCents", "remainingCents", "inCharge", "dispute",
    }  # fmt: skip
    # El saldo no cambia; lo disponible baja en lo que está en duda.
    account = _public(api, "/public/account", token)[1]
    assert account["customer"]["balanceCents"] == 21_000
    assert (account["customer"]["disputedCents"], account["customer"]["availableCents"]) == (
        9_000,
        12_000,
    )
    seen = _customer(api, customer_id, EMPLOYEE)
    assert (seen["balanceCents"], seen["disputedCents"], seen["disputedCount"]) == (
        21_000,
        9_000,
        1,
    )

    # Aviso de mostrador: no es un pago.
    events = api.get(f"/api/events?since={cursor}")[1]["events"]
    assert [(e["type"], e["customerName"], e["amountCents"]) for e in events] == [
        ("DEBT_DISPUTED", "Lupita", 9_000)
    ]
    assert (events[0]["customerId"], events[0]["debtId"], events[0]["receiptId"]) == (
        customer_id,
        old,
        None,
    )

    # «Cobrar todo» y el pago del cliente dejan fuera la nota en duda.
    everything = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 12_000, "channel": "QR"}
    )[1]["charge"]
    assert everything["debtIds"] == [new]
    assert api.post("/api/charges", {"debtIds": [old], "channel": "QR"})[1]["code"] == (
        "DEBT_DISPUTED"
    )
    assert api.post(f"/api/charges/{everything['id']}/cancel")[0] == 200
    own = _send(api, "POST", "/public/charges", token, {"all": True, "channel": "QR"})
    assert own[0] == 201 and own[1]["charge"]["amountCents"] == 12_000
    assert emit("normal", {"id": own[1]["charge"]["id"]} | own[1]["charge"]) == ["RECORDED"]
    assert _customer(api, customer_id)["balanceCents"] == 9_000

    # La lista de la tienda, para dueña y empleado.
    for who in (OWNER, EMPLOYEE):
        status, listed = api.get("/api/disputes", who)
        assert status == 200
        assert (listed["count"], listed["totalCents"]) == (1, 9_000)
        [entry] = listed["disputes"]
        assert (entry["customer"]["id"], entry["debt"]["id"]) == (customer_id, old)
        assert entry["debt"]["dispute"]["reason"] == "WRONG_AMOUNT"
    assert "phone" not in api.get("/api/disputes", EMPLOYEE)[1]["disputes"][0]["customer"]

    # Cancelar es solo de la dueña; «Sí es suya» la decide el empleado.
    refused = api.post(f"/api/debts/{old}/dispute/resolve", {"resolution": "CANCELLED"}, EMPLOYEE)
    assert refused[0] == 403
    assert api.post(f"/api/debts/{old}/dispute/resolve", {"resolution": "QUIZA"})[1]["code"] == (
        "INVALID_DISPUTE_RESOLUTION"
    )
    status, resolved = api.post(
        f"/api/debts/{old}/dispute/resolve", {"resolution": "KEPT"}, EMPLOYEE
    )
    assert status == 200, resolved
    assert resolved["debt"]["dispute"] | {"at": 0, "resolvedAt": 0} == {
        "open": False,
        "at": 0,
        "reason": "WRONG_AMOUNT",
        "cents": 0,
        "resolvedAt": 0,
        "resolution": "KEPT",
        "resolvedBy": "dev-employee",
    }
    assert resolved["debt"]["availableCents"] == 9_000
    assert api.get("/api/disputes")[1] == {"count": 0, "totalCents": 0, "disputes": []}
    [shown] = _public(api, "/public/account", token)[1]["debts"]
    assert shown["dispute"] == {"open": False, "reason": "WRONG_AMOUNT", "resolution": "KEPT"}
    assert "resolvedBy" not in json.dumps(shown), "el cliente no ve quién de la tienda resolvió"
    # Resuelta, ya no se puede volver a marcar.
    assert _dispute(api, token, old)[1]["code"] == "DISPUTE_RESOLVED"

    logs = capfd.readouterr().out
    assert token not in logs and "5555550101" not in logs and "Lupita" not in logs


def test_quitar_la_duda_y_los_limites_de_la_ruta_publica(api: Api) -> None:  # noqa: F811
    customer_id, debts = api.customer_with_debts(*([1_000] * 6))
    other_id, (theirs,) = api.customer_with_debts(5_000)
    token = _link(api, customer_id)["token"]

    assert _dispute(api, token, theirs)[:2] == (
        404,
        {"code": "DEBT_NOT_FOUND", "message": "No encontramos esa nota."},
    )
    assert _dispute(api, token, debts[0], "OTRO")[1]["code"] == "INVALID_DISPUTE_REASON"
    assert _send(api, "POST", f"/public/debts/{debts[0]}/dispute", None, {"reason": "NOT_ME"})[
        :2
    ] == (404, INVALID)
    assert _send(api, "DELETE", f"/public/debts/{debts[0]}/dispute", token)[1]["code"] == (
        "DEBT_NOT_DISPUTED"
    )

    assert _dispute(api, token, debts[0])[0] == 201
    status, body, _ = _send(api, "DELETE", f"/public/debts/{debts[0]}/dispute", token)
    assert status == 200 and body["debt"]["dispute"] is None
    assert _customer(api, customer_id)["disputedCents"] == 0
    # Puede volver a marcarla: la tienda no la ha resuelto.
    for debt_id in debts[:4]:
        assert _dispute(api, token, debt_id)[0] == 201
    # Ya van cinco dudas hoy.
    status, body, headers = _dispute(api, token, debts[4])
    assert status == 429 and int(headers["retry-after"]) > 0, body
    seen = _customer(api, customer_id)
    assert (seen["disputedCents"], seen["disputedCount"]) == (4_000, 4)
    assert _customer(api, other_id)["disputedCount"] == 0


def test_se_pago_por_fuera_y_cancelar_o_perdonar_una_nota_en_duda(api: Api, emit) -> None:  # noqa: F811
    customer_id, (first, second, third) = api.customer_with_debts(9_000, 12_000, 5_000)
    token = _link(api, customer_id)["token"]
    _pay_part(api, emit, customer_id, 4_000)  # abono a la más vieja
    cursor = api.get("/api/events")[1]["cursor"]

    # «Se pagó por fuera» lo puede hacer el empleado y no es un pago.
    status, settled = api.post(f"/api/debts/{third}/settle-outside", token=EMPLOYEE)
    assert status == 200, settled
    assert (settled["debt"]["status"], settled["debt"]["forgiveReason"]) == (
        "FORGIVEN",
        "SETTLED_OUTSIDE",
    )
    assert settled["debt"]["forgivenCents"] == 5_000
    # El único aviso es el del abono de antes (mismo segundo que el cursor).
    events = api.get(f"/api/events?since={cursor}")[1]["events"]
    assert [e["type"] for e in events] in ([], ["CHARGE_PAID"])
    summary = api.get("/api/summary", OWNER)[1]
    assert summary["collectedCents"] == 4_000, "lo cerrado por fuera no cuenta como cobrado"
    assert api.post(f"/api/debts/{third}/settle-outside")[1]["code"] == "DEBT_NOT_OPEN"

    assert _dispute(api, token, first, "ALREADY_PAID")[0] == 201
    assert _dispute(api, token, second)[0] == 201
    # Con pagos no se cancela: se perdona lo que falta. Sin pagos, se cancela.
    assert (
        api.post(f"/api/debts/{first}/dispute/resolve", {"resolution": "CANCELLED"}, OWNER)[1][
            "code"
        ]
        == "DEBT_PARTLY_PAID"
    )
    forgiven = api.post(f"/api/debts/{first}/dispute/resolve", {"resolution": "FORGIVEN"}, OWNER)
    assert forgiven[0] == 200 and forgiven[1]["debt"]["forgivenCents"] == 5_000
    cancelled = api.post(f"/api/debts/{second}/dispute/resolve", {"resolution": "CANCELLED"}, OWNER)
    assert cancelled[0] == 200 and cancelled[1]["debt"]["status"] == "CANCELLED"
    assert cancelled[1]["debt"]["dispute"]["resolution"] == "CANCELLED"

    seen = _customer(api, customer_id)
    assert (seen["balanceCents"], seen["disputedCents"], seen["disputedCount"]) == (0, 0, 0)
    assert _public(api, "/public/account", token)[1]["debts"] == []
