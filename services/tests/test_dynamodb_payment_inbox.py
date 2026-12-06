from typing import Any

import pytest
from botocore.exceptions import ClientError

from fiado.application.ports import Delivery, InboxResult, PaymentSource, StoredPayment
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
        assert all(put["ConditionExpression"] == "attribute_not_exists(PK)" for put in puts)
        reasons = [{"Code": "ConditionalCheckFailed" if k in self.items else "None"} for k in keys]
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
    return inbox.record(delivery=delivery, payments=payments, source=source, received_at=FAKE_NOW)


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
