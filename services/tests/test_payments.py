import pytest

from fiado.domain.payments import (
    Channel,
    InvalidPaymentNotification,
    payment_from_transaction,
    payments_from_webhook_event,
)
from tests.fakes import BANK_EVENT, LINK_EVENT, PUSH_EVENT, QR_EVENT, fixture


def test_pago_de_qr_usa_el_id_del_qr_como_referencia() -> None:
    [payment] = payments_from_webhook_event(fixture(QR_EVENT))

    assert payment.channel is Channel.QR
    assert payment.transaction_id == "01TXQRFICTICIA000000000001"
    assert payment.pey_reference == "IDCFICTICIO0001"
    assert payment.amount_cents == 15050
    assert (payment.store_id, payment.charge_id) == ("tienda-demo", "cobro-demo-qr")
    assert payment.api_key_id == "01APIKEYFICTICIA0000000001"


def test_pago_de_solicitud_al_celular_usa_la_transaccion_como_referencia() -> None:
    [payment] = payments_from_webhook_event(fixture(PUSH_EVENT))

    assert payment.channel is Channel.PUSH
    assert payment.pey_reference == payment.transaction_id == "01TXPNFICTICIA000000000001"
    assert payment.amount_cents == 10000


def test_link_de_pago_da_un_pago_por_transaccion_con_la_base_como_monto() -> None:
    first, second = payments_from_webhook_event(fixture(LINK_EVENT))

    assert {first.channel, second.channel} == {Channel.LINK}
    assert first.pey_reference == second.pey_reference == "01LINKFICTICIO000000000001"
    assert first.amount_cents == 6000, "63.50 cobrados menos 3.50 de comisión"
    assert second.amount_cents == 4000
    assert first.charge_id == "cobro-demo-link"


def test_link_sin_metadata_toma_el_cobro_de_client_reference_id() -> None:
    event = fixture(LINK_EVENT)
    for transaction in event["transactions"]:
        transaction["metadata"] = {}

    payments = payments_from_webhook_event(event)

    assert {p.charge_id for p in payments} == {"cobro-demo-link"}
    assert {p.store_id for p in payments} == {None}


def test_link_en_proceso_sin_transacciones_no_trae_pagos() -> None:
    assert (
        payments_from_webhook_event(fixture(LINK_EVENT, status="PROCESSING", transactions=[])) == []
    )


@pytest.mark.parametrize("event", [fixture(BANK_EVENT), {"type": "evento.futuro"}, {}])
def test_eventos_sin_pagos_devuelven_lista_vacia(event: dict) -> None:
    assert payments_from_webhook_event(event) == []


def test_sin_external_metadata_el_cobro_queda_por_localizar_con_la_referencia() -> None:
    [payment] = payments_from_webhook_event(fixture(QR_EVENT, metadata={"trackingKey": "1"}))

    assert payment.charge_id is None
    assert payment.store_id is None
    assert payment.pey_reference == "IDCFICTICIO0001"


def test_no_lee_store_ni_charge_fuera_de_external_metadata() -> None:
    [payment] = payments_from_webhook_event(fixture(QR_EVENT, metadata={"chargeId": "x"}))

    assert payment.charge_id is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"transactionId": ""},
        {"transactionId": None},
        {"amount": 0},
        {"amount": "x"},
        {"amount": 10.005},
        {"codiQrId": None},
    ],
)
def test_rechaza_pagos_de_qr_incompletos(overrides: dict) -> None:
    with pytest.raises(InvalidPaymentNotification):
        payments_from_webhook_event(fixture(QR_EVENT, **overrides))


def test_rechaza_link_con_transacciones_mal_formadas() -> None:
    with pytest.raises(InvalidPaymentNotification):
        payments_from_webhook_event(fixture(LINK_EVENT, transactions=[{"amount": 5}]))
    with pytest.raises(InvalidPaymentNotification):
        payments_from_webhook_event(fixture(LINK_EVENT, paymentLinkId=None))


def test_transaccion_consultada_equivale_al_pago_del_webhook() -> None:
    [from_webhook] = payments_from_webhook_event(fixture(QR_EVENT))
    consulted = {
        "id": "01TXQRFICTICIA000000000001",
        "status": "PAID",
        "amount": 150.5,
        "payableType": "API_CODI_QR",
        "payableId": "IDCFICTICIO0001",
        "datePaid": 1799999995,
        "metadata": {"externalMetadata": {"storeId": "tienda-demo", "chargeId": "cobro-demo-qr"}},
    }

    from_query = payment_from_transaction(consulted)

    assert from_query is not None
    assert (from_query.transaction_id, from_query.amount_cents, from_query.pey_reference) == (
        from_webhook.transaction_id,
        from_webhook.amount_cents,
        from_webhook.pey_reference,
    )
    assert from_query.charge_id == from_webhook.charge_id


def test_transaccion_pendiente_no_es_un_pago() -> None:
    assert payment_from_transaction({"id": "01TX", "status": "PENDING", "amount": 1}) is None
