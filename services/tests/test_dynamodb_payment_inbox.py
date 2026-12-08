from typing import Any

import pytest
from botocore.exceptions import ClientError

from fiado.application.ports import (
    Delivery,
    ExceptionNote,
    ExceptionReason,
    InboxResult,
    PaymentSource,
    StoredPayment,
)
from fiado.domain.payments import payments_from_webhook_event
from fiado.infrastructure.dynamodb_payment_inbox import (
    DELIVERY_RETENTION_SECONDS,
    DynamoDbPaymentInbox,
)
from tests.fakes import FAKE_NOW, LINK_EVENT, QR_EVENT, fixture

QR_TX = "01TXQRFICTICIA000000000001"


class FakeDynamoDb:
    """Simula transacciones con escrituras condicionales sobre un diccionario."""

    def __init__(self) -> None:
        self.items: dict[tuple[str, str], dict[str, Any]] = {}
        self.fail_with: ClientError | None = None
        self.transactions = 0

    def transact_write_items(self, *, TransactItems: list[dict[str, Any]]) -> None:  # noqa: N803
        self.transactions += 1
        if self.fail_with:
            raise self.fail_with
        puts = [item["Put"] for item in TransactItems]
        keys = [(put["Item"]["PK"]["S"], put["Item"]["SK"]["S"]) for put in puts]
        # Entregas y pagos son condicionales; las excepciones (EXC#) y su aviso (EVT#) no.
        conditional = [not key[1].startswith(("EXC#", "EVT#")) for key in keys]
        for put, expected in zip(puts, conditional, strict=True):
            assert (put.get("ConditionExpression") == "attribute_not_exists(PK)") is expected
        reasons = [
            {"Code": "ConditionalCheckFailed" if checked and key in self.items else "None"}
            for key, checked in zip(keys, conditional, strict=True)
        ]
        if any(reason["Code"] != "None" for reason in reasons):
            raise ClientError(
                {
                    "Error": {"Code": "TransactionCanceledException"},
                    "CancellationReasons": reasons,
                },
                "TransactWriteItems",
            )
        for key, put in zip(keys, puts, strict=True):
            self.items[key] = put["Item"]


@pytest.fixture
def db() -> FakeDynamoDb:
    return FakeDynamoDb()


@pytest.fixture
def inbox(db: FakeDynamoDb) -> DynamoDbPaymentInbox:
    return DynamoDbPaymentInbox(client=db, table_name="tabla-ficticia")


def _record(
    inbox: DynamoDbPaymentInbox,
    delivery_id: str | None,
    event: dict[str, Any],
    source: PaymentSource = PaymentSource.WEBHOOK,
) -> InboxResult:
    payments = [StoredPayment("tienda-demo", p) for p in payments_from_webhook_event(event)]
    delivery = Delivery(delivery_id, event["type"]) if delivery_id else None
    return inbox.record(
        delivery=delivery,
        payments=payments,
        source=source,
        received_at=FAKE_NOW,
        store_id="tienda-demo",
    )


def test_escribe_entrega_y_pago_con_las_claves_del_modelo(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    assert _record(inbox, "msg_1", fixture(QR_EVENT)).recorded == (QR_TX,)

    delivery = db.items[("WH#msg_1", "WH")]
    payment = db.items[("STORE#tienda-demo", f"PAY#{QR_TX}")]
    assert delivery["expiresAt"] == {"N": str(FAKE_NOW + DELIVERY_RETENTION_SECONDS)}
    assert payment["amountCents"] == {"N": "15050"}
    assert payment["chargeId"] == {"S": "cobro-demo-qr"}
    assert payment["peyReference"] == {"S": "IDCFICTICIO0001"}
    assert payment["source"] == {"S": "WEBHOOK"}
    assert "expiresAt" not in payment, "un pago nunca debe caducar"
    assert db.transactions == 1, "entrega y pago van en una sola transacción"


def test_misma_entrega_es_duplicada_y_no_escribe_nada(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    _record(inbox, "msg_1", fixture(QR_EVENT))

    result = _record(inbox, "msg_1", fixture(QR_EVENT, transactionId="01TXOTRA"))

    assert result.duplicate_delivery
    assert len(db.items) == 2


def test_misma_transaccion_en_otra_entrega_conserva_el_pago_original(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    _record(inbox, "msg_1", fixture(QR_EVENT))

    result = _record(inbox, "msg_2", fixture(QR_EVENT, amount=999))

    assert result == InboxResult(duplicates=(QR_TX,))
    assert db.items[("STORE#tienda-demo", f"PAY#{QR_TX}")]["amountCents"] == {"N": "15050"}
    assert ("WH#msg_2", "WH") in db.items


def test_link_con_una_transaccion_ya_vista_escribe_solo_la_nueva(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    full = fixture(LINK_EVENT)
    _record(inbox, "msg_1", fixture(LINK_EVENT, transactions=full["transactions"][:1]))

    result = _record(inbox, "msg_2", full)

    assert result.recorded == ("01TXLINKFICTICIA0000000002",)
    assert result.duplicates == ("01TXLINKFICTICIA0000000001",)
    assert len([key for key in db.items if key[1].startswith("PAY#")]) == 2


def test_evento_sin_pagos_solo_escribe_la_entrega(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    event = {"type": "bank.account.updated"}

    assert _record(inbox, "msg_3", event) == InboxResult()
    assert _record(inbox, "msg_3", event).duplicate_delivery
    assert list(db.items) == [("WH#msg_3", "WH")]


def test_conciliacion_escribe_el_pago_sin_entrega(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    first = _record(inbox, None, fixture(QR_EVENT), PaymentSource.RECONCILIATION)
    second = _record(inbox, None, fixture(QR_EVENT), PaymentSource.RECONCILIATION)

    assert first.recorded == (QR_TX,)
    assert second == InboxResult(duplicates=(QR_TX,))
    assert list(db.items) == [("STORE#tienda-demo", f"PAY#{QR_TX}")]
    assert db.items[("STORE#tienda-demo", f"PAY#{QR_TX}")]["source"] == {"S": "RECONCILIATION"}


@pytest.mark.parametrize(
    "response",
    [
        {"Error": {"Code": "ProvisionedThroughputExceededException"}},
        {
            "Error": {"Code": "TransactionCanceledException"},
            "CancellationReasons": [{"Code": "TransactionConflict"}, {"Code": "None"}],
        },
        {
            "Error": {"Code": "TransactionCanceledException"},
            "CancellationReasons": [{"Code": "None"}, {"Code": "ThrottlingError"}],
        },
    ],
)
def test_otros_errores_se_propagan_para_que_pey_reintente(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb, response: dict
) -> None:
    db.fail_with = ClientError(response, "TransactWriteItems")

    with pytest.raises(ClientError):
        _record(inbox, "msg_1", fixture(QR_EVENT))
    assert db.items == {}


# --- Excepciones ----------------------------------------------------------------

EXCEPTION_SK_PREFIX = "EXC#2027-01-15T08:00:00Z#"  # FAKE_NOW en UTC
MISMATCH = ExceptionNote(ExceptionReason.STORE_MISMATCH, "storeId ajeno")
MALFORMED = ExceptionNote(ExceptionReason.MALFORMED_EVENT, "Falta codiQrId")


def _record_with_exception(inbox: DynamoDbPaymentInbox, delivery_id: str) -> InboxResult:
    [payment] = payments_from_webhook_event(fixture(QR_EVENT))
    return inbox.record(
        delivery=Delivery(delivery_id, QR_EVENT),
        payments=[StoredPayment("tienda-demo", payment, MISMATCH)],
        source=PaymentSource.WEBHOOK,
        received_at=FAKE_NOW,
        store_id="tienda-demo",
    )


def test_pago_con_excepcion_escribe_la_excepcion_en_la_misma_transaccion(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    _record_with_exception(inbox, "msg_1")

    assert db.transactions == 1
    exception = db.items[("STORE#tienda-demo", f"{EXCEPTION_SK_PREFIX}{QR_TX}")]
    assert exception["entity"] == {"S": "Exception"}
    assert exception["status"] == {"S": "OPEN"}
    assert exception["reason"] == {"S": "STORE_MISMATCH"}
    assert exception["transactionId"] == {"S": QR_TX}
    assert exception["amountCents"] == {"N": "15050"}
    assert "expiresAt" not in exception
    # El mostrador se entera con un aviso propio, que no trae cliente y caduca solo.
    [notice] = [item for key, item in db.items.items() if key[1].startswith("EVT#")]
    assert notice["type"] == {"S": "PAYMENT_HELD"}
    assert notice["amountCents"] == {"N": "15050"}
    assert "customerName" not in notice and "expiresAt" in notice


def test_pago_repetido_no_abre_otra_excepcion(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    _record_with_exception(inbox, "msg_1")

    result = _record_with_exception(inbox, "msg_2")

    assert result.duplicates == (QR_TX,)
    assert len([key for key in db.items if key[1].startswith("EXC#")]) == 1


def test_entrega_mal_formada_guarda_entrega_y_excepcion_una_sola_vez(
    inbox: DynamoDbPaymentInbox, db: FakeDynamoDb
) -> None:
    def record() -> InboxResult:
        return inbox.record(
            delivery=Delivery("msg_9", QR_EVENT),
            payments=[],
            source=PaymentSource.WEBHOOK,
            received_at=FAKE_NOW,
            store_id="tienda-demo",
            delivery_exception=MALFORMED,
        )

    assert record() == InboxResult()
    assert record().duplicate_delivery

    [notice_key] = [key[1] for key in db.items if key[1].startswith("EVT#")]
    assert set(db.items) == {
        ("WH#msg_9", "WH"),
        ("STORE#tienda-demo", f"{EXCEPTION_SK_PREFIX}WH#msg_9"),
        ("STORE#tienda-demo", notice_key),
    }
    assert notice_key.startswith("EVT#2027-01-15T08:00:00Z#") and notice_key.endswith(
        "-REV-WH-msg_9"
    )
    exception = db.items[("STORE#tienda-demo", f"{EXCEPTION_SK_PREFIX}WH#msg_9")]
    assert exception["reason"] == {"S": "MALFORMED_EVENT"}
    assert exception["detail"] == {"S": "Falta codiQrId"}
    assert exception["webhookId"] == {"S": "msg_9"}
