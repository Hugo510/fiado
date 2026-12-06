"""El adaptador de DynamoDB contra DynamoDB Local, con la tabla del script local."""

import pytest

from fiado.application.ports import Delivery, InboxResult, PaymentSource, StoredPayment
from fiado.domain.payments import payments_from_webhook_event
from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox
from fiado_local.table import ensure_table, load_schema
from tests.fakes import FAKE_NOW, LINK_EVENT, QR_EVENT, fixture

pytestmark = pytest.mark.integration
QR_TX = "01TXQRFICTICIA000000000001"


def _record(inbox, delivery_id, event, source=PaymentSource.WEBHOOK) -> InboxResult:
    payments = [StoredPayment("tienda-demo", p) for p in payments_from_webhook_event(event)]
    delivery = Delivery(delivery_id, event["type"]) if delivery_id else None
    return inbox.record(delivery=delivery, payments=payments, source=source, received_at=FAKE_NOW)


def _items(client, table: str) -> dict[tuple[str, str], dict]:
    scanned = client.scan(TableName=table, ConsistentRead=True)["Items"]
    return {(item["PK"]["S"], item["SK"]["S"]): item for item in scanned}


@pytest.fixture
def inbox(dynamodb_table) -> DynamoDbPaymentInbox:
    client, table = dynamodb_table
    return DynamoDbPaymentInbox(client=client, table_name=table)


def test_la_tabla_local_tiene_las_llaves_indices_y_ttl_del_esquema(dynamodb_table) -> None:
    client, table = dynamodb_table
    schema = load_schema()

    description = client.describe_table(TableName=table)["Table"]
    ttl = client.describe_time_to_live(TableName=table)["TimeToLiveDescription"]

    assert description["KeySchema"] == [
        {"AttributeName": "PK", "KeyType": "HASH"},
        {"AttributeName": "SK", "KeyType": "RANGE"},
    ]
    indexes = {i["IndexName"]: i["KeySchema"] for i in description["GlobalSecondaryIndexes"]}
    assert indexes == {
        "GSI1": [
            {"AttributeName": "GSI1PK", "KeyType": "HASH"},
            {"AttributeName": "GSI1SK", "KeyType": "RANGE"},
        ],
        "GSI2": [{"AttributeName": "GSI2PK", "KeyType": "HASH"}],
    }
    assert ttl["AttributeName"] == schema["timeToLiveAttribute"] == "expiresAt"
    assert ttl["TimeToLiveStatus"] in ("ENABLED", "ENABLING")
    assert ensure_table(client, table) is False, "crear la tabla dos veces no falla"


def test_entrega_y_pago_se_escriben_juntos(inbox, dynamodb_table) -> None:
    client, table = dynamodb_table

    assert _record(inbox, "msg_1", fixture(QR_EVENT)).recorded == (QR_TX,)

    items = _items(client, table)
    assert set(items) == {("WH#msg_1", "WH"), ("STORE#tienda-demo", f"PAY#{QR_TX}")}
    payment = items[("STORE#tienda-demo", f"PAY#{QR_TX}")]
    assert payment["amountCents"] == {"N": "15050"}
    assert "expiresAt" not in payment
    assert "expiresAt" in items[("WH#msg_1", "WH")]


def test_misma_entrega_no_escribe_nada_mas(inbox, dynamodb_table) -> None:
    client, table = dynamodb_table
    _record(inbox, "msg_1", fixture(QR_EVENT))

    result = _record(inbox, "msg_1", fixture(QR_EVENT, transactionId="01TXOTRA"))

    assert result.duplicate_delivery
    assert len(_items(client, table)) == 2


def test_misma_transaccion_en_otra_entrega_conserva_el_pago_original(inbox, dynamodb_table) -> None:
    client, table = dynamodb_table
    _record(inbox, "msg_1", fixture(QR_EVENT))

    result = _record(inbox, "msg_2", fixture(QR_EVENT, amount=999))

    items = _items(client, table)
    assert result == InboxResult(duplicates=(QR_TX,))
    assert items[("STORE#tienda-demo", f"PAY#{QR_TX}")]["amountCents"] == {"N": "15050"}
    assert ("WH#msg_2", "WH") in items


def test_link_con_una_transaccion_ya_vista_escribe_solo_la_nueva(inbox, dynamodb_table) -> None:
    client, table = dynamodb_table
    full = fixture(LINK_EVENT)
    _record(inbox, "msg_1", fixture(LINK_EVENT, transactions=full["transactions"][:1]))

    result = _record(inbox, "msg_2", full)

    assert result.recorded == ("01TXLINKFICTICIA0000000002",)
    assert result.duplicates == ("01TXLINKFICTICIA0000000001",)
    assert len([key for key in _items(client, table) if key[1].startswith("PAY#")]) == 2


def test_conciliacion_y_webhook_del_mismo_pago_dejan_un_registro(inbox, dynamodb_table) -> None:
    client, table = dynamodb_table

    first = _record(inbox, None, fixture(QR_EVENT), PaymentSource.RECONCILIATION)
    second = _record(inbox, "msg_1", fixture(QR_EVENT))

    items = _items(client, table)
    assert first.recorded == (QR_TX,)
    assert second == InboxResult(duplicates=(QR_TX,))
    assert items[("STORE#tienda-demo", f"PAY#{QR_TX}")]["source"] == {"S": "RECONCILIATION"}
    assert len(items) == 2
