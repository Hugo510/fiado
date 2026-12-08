"""Lo que la bocina necesita de `GET /api/events`, de punta a punta en local."""

import time

import pytest

from tests.e2e.test_fiado_api import EMPLOYEE, Api, api, emit, simulator  # noqa: F401

pytestmark = pytest.mark.integration


def test_los_avisos_dicen_si_fue_abono_y_traen_la_hora_del_servidor(api: Api, emit) -> None:  # noqa: F811
    customer_id, (first, second) = api.customer_with_debts(6_000, 3_000)
    status, start = api.get("/api/events", EMPLOYEE)
    assert status == 200 and start["events"] == []
    assert abs(start["now"] - time.time()) < 5
    since = "2000-01-01T00:00:00Z"

    status, partial = api.post(
        "/api/charges", {"customerId": customer_id, "channel": "QR", "amountCents": 2_000}
    )
    assert status == 201, partial
    assert emit("normal", partial["charge"]) == ["RECORDED"]
    # Abono es el pago que no deja la cuenta en cero; este sí la deja.
    status, full = api.post("/api/charges", {"debtIds": [first, second], "channel": "QR"})
    assert status == 201, full
    assert emit("normal", full["charge"]) == ["RECORDED"]

    status, news = api.get(f"/api/events?since={since}", EMPLOYEE)

    assert status == 200 and abs(news["now"] - time.time()) < 5
    paid = {event["chargeId"]: event for event in news["events"] if event["type"] == "CHARGE_PAID"}
    assert paid[partial["charge"]["id"]]["partial"] is True
    assert paid[full["charge"]["id"]]["partial"] is False
    assert all(event["demo"] is False for event in news["events"])
    assert all(abs(event["createdAt"] - news["now"]) < 60 for event in paid.values())


def test_un_caso_por_revisar_deja_un_aviso_que_no_es_un_pago(api: Api, emit) -> None:  # noqa: F811
    _, (debt,) = api.customer_with_debts(5_000)
    status, created = api.post("/api/charges", {"debtIds": [debt], "channel": "QR"})
    assert status == 201, created
    emit("wrong-amount", created["charge"])

    _, news = api.get("/api/events?since=2000-01-01T00:00:00Z", EMPLOYEE)

    held = [event for event in news["events"] if event["type"] == "PAYMENT_HELD"]
    assert len(held) >= 1
    # No trae cliente ni comprobante: la bocina no tiene nada que leer en voz alta.
    assert held[-1]["customerName"] == "" and held[-1]["receiptId"] is None
    assert held[-1]["amountCents"] > 0
