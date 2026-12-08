"""«Fiado en la calle» de punta a punta en local: HTTP, DynamoDB Local y el simulador."""

import pytest

from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api, emit, simulator  # noqa: F401

pytestmark = pytest.mark.integration


def test_el_empleado_recibe_el_mismo_sin_permiso_que_en_el_corte(api: Api) -> None:  # noqa: F811
    denied = api.get("/api/dashboard", EMPLOYEE)

    assert denied[0] == 403
    assert denied == api.get("/api/summary", EMPLOYEE)
    assert api.get("/api/dashboard", None)[0] == 401


def test_el_tablero_refleja_un_pago_y_un_cierre_por_fuera(api: Api, emit) -> None:  # noqa: F811
    customer_id, (paid, outside, open_debt) = api.customer_with_debts(6_000, 3_000, 1_000)
    status, created = api.post("/api/charges", {"debtIds": [paid], "channel": "QR"})
    assert status == 201, created
    assert emit("normal", created["charge"]) == ["RECORDED"]
    assert api.post(f"/api/debts/{outside}/settle-outside", {}, EMPLOYEE)[0] == 200

    status, board = api.get("/api/dashboard", OWNER)

    assert status == 200, board
    assert set(board) == {
        "date", "totalCents", "owingCustomers", "aging", "topDebtors", "week",
        "weekNotedCents", "weekCollectedCents", "collectedByOrigin", "people",
        "disputes", "closures",
    }  # fmt: skip
    assert (board["totalCents"], board["owingCustomers"]) == (1_000, 1)
    assert [bucket["bucket"] for bucket in board["aging"]] == [
        "UP_TO_7", "FROM_8_TO_15", "FROM_16_TO_30", "OVER_30",
    ]  # fmt: skip
    assert board["aging"][0] == {"bucket": "UP_TO_7", "cents": 1_000, "customers": 1}
    [debtor] = board["topDebtors"]
    assert debtor["customer"]["id"] == customer_id
    assert debtor["ageDays"] == 0 and debtor["lastPaidAt"] is not None
    assert debtor["customer"]["oldestOpenDebtAt"] is not None
    assert len(board["week"]) == 7
    assert board["week"][-1] == {
        "date": board["date"], "notedCents": 10_000, "collectedCents": 6_000,
    }  # fmt: skip
    assert board["collectedByOrigin"] == {"COUNTER": 6_000, "CUSTOMER": 0, "PAYDAY": 0}
    assert board["people"] == [
        {
            "label": "Empleado", "notedCount": 3, "notedCents": 10_000,
            "chargedCount": 1, "chargedCents": 6_000,
        }
    ]  # fmt: skip
    assert board["disputes"] == {"count": 0, "cents": 0}
    assert board["closures"] == [
        {
            "days": days, "codiCents": 6_000, "outsideCents": 3_000, "outsideCount": 1,
            "codiPercent": 67, "outsidePercent": 33,
        }
        for days in (7, 30)
    ]  # fmt: skip
    # El empleado no recibe las fechas que alimentan el tablero.
    [seen] = [
        c for c in api.get("/api/customers", EMPLOYEE)[1]["customers"] if c["id"] == customer_id
    ]
    assert "oldestOpenDebtAt" not in seen and "lastPaidAt" not in seen
    assert open_debt
