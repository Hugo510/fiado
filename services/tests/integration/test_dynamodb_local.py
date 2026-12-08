"""El adaptador de DynamoDB contra DynamoDB Local, con la tabla del script local."""

import pytest

from fiado.application.ports import Delivery, InboxResult, PaymentSource, StoredPayment
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.charges import ChargeStatus, new_charge, split_whole_debts
from fiado.domain.customers import new_customer
from fiado.domain.debts import new_debt
from fiado.domain.errors import Conflict
from fiado.domain.payments import Channel, payment_from_transaction, payments_from_webhook_event
from fiado.infrastructure.dynamodb_ledger import DynamoDbLedger
from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox
from fiado_local.table import ensure_table, load_schema
from tests.fakes import FAKE_NOW, LINK_EVENT, QR_EVENT, Numbers, fixture

pytestmark = pytest.mark.integration
QR_TX = "01TXQRFICTICIA000000000001"


def _record(inbox, delivery_id, event, source=PaymentSource.WEBHOOK) -> InboxResult:
    payments = [StoredPayment("tienda-demo", p) for p in payments_from_webhook_event(event)]
    delivery = Delivery(delivery_id, event["type"]) if delivery_id else None
    return inbox.record(
        delivery=delivery,
        payments=payments,
        source=source,
        received_at=FAKE_NOW,
        store_id="tienda-demo",
    )


def _items(client, table: str) -> dict[tuple[str, str], dict]:
    scanned = client.scan(TableName=table, ConsistentRead=True)["Items"]
    return {(item["PK"]["S"], item["SK"]["S"]): item for item in scanned}


_NUMBERS = Numbers()


def _recorder(inbox, dynamodb_table) -> RecordPeyPayments:
    client, table = dynamodb_table
    return RecordPeyPayments(
        inbox=inbox,
        ledger=DynamoDbLedger(client=client, table_name=table, store_id="tienda-demo"),
        store_id="tienda-demo",
        clock=lambda: FAKE_NOW,
        new_receipt_id=_NUMBERS.receipt_id,
        new_folio=_NUMBERS.folio,
    )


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


def test_webhook_sin_metadata_y_conciliacion_con_metadata_dejan_un_solo_pago(
    inbox: DynamoDbPaymentInbox, dynamodb_table
) -> None:
    client, table = dynamodb_table
    record = _recorder(inbox, dynamodb_table)
    from_webhook = payments_from_webhook_event(fixture(QR_EVENT, metadata={}))
    from_pey = payment_from_transaction(
        {
            "id": QR_TX,
            "status": "PAID",
            "amount": 150.5,
            "payableType": "API_CODI_QR",
            "payableId": "IDCFICTICIO0001",
            "metadata": {"externalMetadata": {"storeId": "otra-tienda", "chargeId": "cobro-x"}},
        }
    )

    first = record.execute(
        from_webhook, source=PaymentSource.WEBHOOK, delivery=Delivery("msg_1", QR_EVENT)
    )
    second = record.execute([from_pey], source=PaymentSource.RECONCILIATION)

    assert first.recorded == (QR_TX,)
    assert second.duplicates == (QR_TX,)
    assert {key for key in _items(client, table) if not key[1].startswith(("EXC#", "EVT#"))} == {
        ("WH#msg_1", "WH"),
        ("STORE#tienda-demo", f"PAY#{QR_TX}"),
    }


def test_store_id_ajeno_y_evento_mal_formado_quedan_como_excepciones_consultables(
    inbox: DynamoDbPaymentInbox, dynamodb_table
) -> None:
    client, table = dynamodb_table
    record = _recorder(inbox, dynamodb_table)
    foreign = {"externalMetadata": {"storeId": "otra-tienda", "chargeId": "cobro-x"}}

    record.execute(
        payments_from_webhook_event(fixture(QR_EVENT, metadata=foreign)),
        source=PaymentSource.WEBHOOK,
        delivery=Delivery("msg_1", QR_EVENT),
    )
    record.record_malformed(Delivery("msg_2", "unknown"), "JSON inválido")
    assert record.record_malformed(Delivery("msg_2", "unknown"), "JSON inválido").duplicate_delivery

    # Así las leerá la bandeja: por negocio y prefijo EXC#.
    found = client.query(
        TableName=table,
        KeyConditionExpression="PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues={":pk": {"S": "STORE#tienda-demo"}, ":sk": {"S": "EXC#"}},
        ConsistentRead=True,
    )["Items"]
    assert sorted(item["reason"]["S"] for item in found) == ["MALFORMED_EVENT", "STORE_MISMATCH"]
    assert all(item["status"]["S"] == "OPEN" for item in found)
    assert ("STORE#tienda-demo", f"PAY#{QR_TX}") in _items(client, table)
    assert not any(key[0] == "STORE#otra-tienda" for key in _items(client, table))


def test_la_bandeja_lee_las_excepciones_y_resolver_es_condicional(
    inbox: DynamoDbPaymentInbox, dynamodb_table
) -> None:
    client, table = dynamodb_table
    record = _recorder(inbox, dynamodb_table)
    ledger = DynamoDbLedger(client=client, table_name=table, store_id="tienda-demo")
    foreign = {"externalMetadata": {"storeId": "otra-tienda", "chargeId": "cobro-x"}}
    record.execute(
        payments_from_webhook_event(fixture(QR_EVENT, metadata=foreign)),
        source=PaymentSource.WEBHOOK,
        delivery=Delivery("msg_1", QR_EVENT),
    )
    record.record_malformed(Delivery("msg_2", "unknown"), "JSON inválido")

    found = ledger.list_exceptions()
    assert sorted(e.reason for e in found) == ["MALFORMED_EVENT", "STORE_MISMATCH"]
    payment_case = next(e for e in found if e.reason == "STORE_MISMATCH")
    assert (payment_case.transaction_id, payment_case.channel) == (QR_TX, "QR")
    assert payment_case.amount_cents and payment_case.is_open
    assert all(character.isalnum() or character in "-_" for e in found for character in e.id)
    assert ledger.get_exception(payment_case.id) == payment_case
    assert ledger.get_exception("no-es-un-id") is None
    assert ledger.get_exception("") is None

    ledger.resolve_exception(
        payment_case.id, note="Devolví el pago", by="dev-owner", at=FAKE_NOW + 60
    )

    stored = ledger.get_exception(payment_case.id)
    assert stored is not None and not stored.is_open
    assert (stored.resolution_note, stored.resolved_by, stored.resolved_at) == (
        "Devolví el pago",
        "dev-owner",
        FAKE_NOW + 60,
    )
    with pytest.raises(Conflict):
        ledger.resolve_exception(payment_case.id, note="Otra", by="dev-owner", at=FAKE_NOW + 90)
    # Un id bien formado que no existe tampoco crea un registro nuevo.
    missing = ledger.list_exceptions()[0].id[:-4] + "AAAA"
    with pytest.raises(Conflict):
        ledger.resolve_exception(missing, note="Otra", by="dev-owner", at=FAKE_NOW + 90)
    assert len(ledger.list_exceptions()) == 2


def test_el_barrido_lee_solo_los_cobros_pendientes(dynamodb_table) -> None:
    client, table = dynamodb_table
    ledger = DynamoDbLedger(client=client, table_name=table, store_id="tienda-demo")
    customer = new_customer(
        customer_id="cliente-1",
        name="Lupita Ficticia",
        phone="5555550101",
        consent=True,
        now=FAKE_NOW,
    )
    ledger.add_customer(customer)
    debts = [
        new_debt(
            debt_id=f"deuda-{n}",
            customer_id=customer.id,
            concept="Pan",
            amount_cents=1_000,
            created_by="dev-owner",
            now=FAKE_NOW,
        )
        for n in (1, 2)
    ]
    charges = []
    for n, debt in enumerate(debts, start=1):
        ledger.add_debt(debt)
        charge = new_charge(
            charge_id=f"cobro-{n}",
            customer=customer,
            split=split_whole_debts(customer, [debt]),
            channel=Channel.QR,
            created_by="dev-owner",
            now=FAKE_NOW,
            validity_seconds=600,
        )
        ledger.reserve_charge(charge, idempotency_key=None)
        charges.append(charge)
    ledger.close_charge(charges[0], ChargeStatus.EXPIRED)

    assert [c.id for c in ledger.list_pending_charges()] == ["cobro-2"]
