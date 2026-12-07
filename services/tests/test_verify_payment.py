"""La conciliación pasa por el mismo registro que el webhook."""

from fiado.application.ports import PaymentLinkStatus, PaymentSource, TransactionPage
from fiado.application.verify_payment import MAX_QR_PAGES, VerifyPeyPayment
from fiado.domain.payments import Channel
from tests.fakes import (
    DEFAULT_STORE,
    LINK_EVENT,
    QR_EVENT,
    FakePeyGateway,
    InMemoryPaymentInbox,
    fixture,
    recorder,
    signed_request,
    webhook_use_case,
)

QR_ID = "IDCFICTICIO0001"


def _qr_transaction(number: int, status: str = "PAID") -> dict:
    return {
        "id": f"01TXQRFICTICIA00000000000{number}",
        "status": status,
        "amount": 150.5,
        "payableType": "API_CODI_QR",
        "payableId": QR_ID,
        "datePaid": 1799999995,
        "metadata": {"externalMetadata": {"storeId": "tienda-demo", "chargeId": "cobro-demo-qr"}},
    }


def _verify(inbox: InMemoryPaymentInbox, pey: FakePeyGateway, sleeps: list[float] | None = None):
    pauses = sleeps if sleeps is not None else []
    return VerifyPeyPayment(pey=pey, recorder=recorder(inbox), sleep=pauses.append)


def test_registra_el_pago_de_un_qr_cuando_el_webhook_no_llego() -> None:
    inbox = InMemoryPaymentInbox()
    pey = FakePeyGateway(qr_pages=[TransactionPage((_qr_transaction(1),), None)])

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert result.paid_transactions == 1
    assert result.inbox.recorded == ("01TXQRFICTICIA000000000001",)
    assert inbox.amounts() == {"01TXQRFICTICIA000000000001": 15050}
    assert inbox.sources["01TXQRFICTICIA000000000001"] is PaymentSource.RECONCILIATION
    assert inbox.deliveries == {}


def test_webhook_y_conciliacion_del_mismo_pago_dejan_un_solo_registro() -> None:
    inbox = InMemoryPaymentInbox()
    body, headers = signed_request(fixture(QR_EVENT))
    webhook_use_case(inbox).execute(body=body, headers=headers)
    stored_by_webhook = dict(inbox.payments)
    pey = FakePeyGateway(qr_pages=[TransactionPage((_qr_transaction(1),), None)])

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert result.inbox.recorded == ()
    assert result.inbox.duplicates == ("01TXQRFICTICIA000000000001",)
    assert inbox.payments == stored_by_webhook


def test_conciliacion_y_luego_webhook_tampoco_duplica() -> None:
    inbox = InMemoryPaymentInbox()
    pey = FakePeyGateway(qr_pages=[TransactionPage((_qr_transaction(1),), None)])
    _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    body, headers = signed_request(fixture(QR_EVENT))
    result = webhook_use_case(inbox).execute(body=body, headers=headers)

    assert result.duplicates == ("01TXQRFICTICIA000000000001",)
    assert len(inbox.payments) == 1


def test_webhook_sin_metadata_y_conciliacion_con_metadata_dejan_un_solo_registro() -> None:
    """La llave no depende de la metadata: el mismo transactionId cae en el mismo lugar."""
    inbox = InMemoryPaymentInbox()
    body, headers = signed_request(fixture(QR_EVENT, metadata={}))
    webhook_use_case(inbox).execute(body=body, headers=headers)
    pey = FakePeyGateway(qr_pages=[TransactionPage((_qr_transaction(1),), None)])

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert result.inbox.recorded == ()
    assert result.inbox.duplicates == ("01TXQRFICTICIA000000000001",)
    assert list(inbox.payments) == [(DEFAULT_STORE, "01TXQRFICTICIA000000000001")]
    assert inbox.sources["01TXQRFICTICIA000000000001"] is PaymentSource.WEBHOOK
    # Solo la excepción del primer registro (no hay cobro); verlo otra vez no abre otra.
    assert inbox.reasons() == ["NO_ACTIVE_CHARGE"]


def test_webhook_sin_metadata_y_conciliacion_con_store_id_ajeno_tampoco_duplica() -> None:
    inbox = InMemoryPaymentInbox()
    body, headers = signed_request(fixture(QR_EVENT, metadata={}))
    webhook_use_case(inbox).execute(body=body, headers=headers)
    foreign = _qr_transaction(1)
    foreign["metadata"]["externalMetadata"]["storeId"] = "otra-tienda"
    pey = FakePeyGateway(qr_pages=[TransactionPage((foreign,), None)])

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert result.inbox.duplicates == ("01TXQRFICTICIA000000000001",)
    assert len(inbox.payments) == 1
    # El pago ya existía: no se abre una excepción por verlo otra vez.
    assert inbox.reasons() == ["NO_ACTIVE_CHARGE"]


def test_transacciones_pendientes_no_se_registran() -> None:
    inbox = InMemoryPaymentInbox()
    pey = FakePeyGateway(qr_pages=[TransactionPage((_qr_transaction(1, "PENDING"),), None)])

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert result.paid_transactions == 0
    assert inbox.payments == {}


def test_pagina_las_transacciones_del_qr_con_pausa_y_sin_rafaga() -> None:
    inbox = InMemoryPaymentInbox()
    sleeps: list[float] = []
    pey = FakePeyGateway(
        qr_pages=[
            TransactionPage((_qr_transaction(1),), "pagina-2"),
            TransactionPage((_qr_transaction(2),), None),
        ]
    )

    result = _verify(inbox, pey, sleeps).execute(channel=Channel.QR, reference=QR_ID)

    assert pey.calls == [("qr", QR_ID, None), ("qr", QR_ID, "pagina-2")]
    assert len(sleeps) == 1 and sleeps[0] > 0
    assert len(inbox.payments) == 2
    assert not result.truncated


def test_el_tope_de_paginas_corta_la_consulta_y_lo_avisa() -> None:
    inbox = InMemoryPaymentInbox()
    pages = [TransactionPage((_qr_transaction(n),), "sigue") for n in range(1, MAX_QR_PAGES + 2)]
    pey = FakePeyGateway(qr_pages=pages)

    result = _verify(inbox, pey).execute(channel=Channel.QR, reference=QR_ID)

    assert len(pey.calls) == MAX_QR_PAGES
    assert result.truncated


def test_verifica_una_solicitud_al_celular_por_su_transaccion() -> None:
    inbox = InMemoryPaymentInbox()
    transaction = {
        "id": "01TXPNFICTICIA000000000001",
        "status": "PAID",
        "amount": 100,
        "payableType": "API_CODI_PN",
        "datePaid": 1799999990,
        "metadata": {},
    }
    pey = FakePeyGateway(transactions={"01TXPNFICTICIA000000000001": transaction})

    result = _verify(inbox, pey).execute(
        channel=Channel.PUSH, reference="01TXPNFICTICIA000000000001"
    )

    assert result.inbox.recorded == ("01TXPNFICTICIA000000000001",)
    [stored] = inbox.payments.values()
    assert stored.payment.pey_reference == "01TXPNFICTICIA000000000001"


def test_verifica_un_link_de_pago_por_cada_transaccion() -> None:
    inbox = InMemoryPaymentInbox()
    event = fixture(LINK_EVENT)
    link = PaymentLinkStatus(
        id=event["paymentLinkId"],
        status="PAID",
        client_reference_id="cobro-demo-link",
        transactions=tuple(event["transactions"]),
    )
    pey = FakePeyGateway(links={link.id: link})

    result = _verify(inbox, pey).execute(channel=Channel.LINK, reference=link.id)

    assert result.paid_transactions == 2
    assert inbox.amounts() == {
        "01TXLINKFICTICIA0000000001": 6000,
        "01TXLINKFICTICIA0000000002": 4000,
    }
    assert {s.payment.charge_id for s in inbox.payments.values()} == {"cobro-demo-link"}
