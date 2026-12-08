"""Cómo se guarda un comprobante en la tabla única.

- Comprobante: `STORE#<id>` / `RCPT#<comprobanteId>`. El identificador empieza
  con el momento en que se registró, así que el corte lee un día por rango de
  llave. En el índice 1: `CUST#<clienteId>` / `RCPT#<fecha>#<comprobanteId>`.
- Folio: `STORE#<id>` / `FOLIO#<folio>`, que apunta al comprobante. Su
  escritura condicional es lo que hace único al folio.
"""

from datetime import UTC, datetime
from typing import Any

from fiado.domain.charges import ChargeKind, ChargeOrigin
from fiado.domain.ids import id_floor
from fiado.domain.payments import Channel
from fiado.domain.receipts import AppliedAs, Receipt, ReceiptLine

RECEIPT_PREFIX = "RCPT#"
FOLIO_PREFIX = "FOLIO#"


def receipt_sort_key(receipt_id: str) -> str:
    return f"{RECEIPT_PREFIX}{receipt_id}"


def receipt_range(start: int, end: int) -> tuple[str, str]:
    """Límites de llave, ambos incluidos, de los comprobantes registrados en `[start, end)`."""
    return f"{RECEIPT_PREFIX}{id_floor(start)}", f"{RECEIPT_PREFIX}{id_floor(end - 1)}~"


def receipt_item(store_key: dict[str, str], receipt: Receipt) -> dict[str, Any]:
    moment = datetime.fromtimestamp(receipt.issued_at, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    item: dict[str, Any] = {
        "PK": store_key,
        "SK": {"S": receipt_sort_key(receipt.id)},
        "GSI1PK": {"S": f"CUST#{receipt.customer_id}"},
        "GSI1SK": {"S": f"{RECEIPT_PREFIX}{moment}#{receipt.id}"},
        "entity": {"S": "Receipt"},
        "receiptId": {"S": receipt.id},
        "folio": {"S": receipt.folio},
        "customerId": {"S": receipt.customer_id},
        "customerFirstName": {"S": receipt.customer_first_name},
        "amountCents": {"N": str(receipt.amount_cents)},
        "issuedAt": {"N": str(receipt.issued_at)},
        "paidAt": {"N": str(receipt.paid_at)},
        "channel": {"S": receipt.channel.value},
        "origin": {"S": receipt.origin.value},
        "kind": {"S": receipt.kind.value},
        "appliedAs": {"S": receipt.applied_as.value},
        "late": {"BOOL": receipt.late},
        "lines": {
            "L": [
                {
                    "M": {
                        "debtId": {"S": line.debt_id},
                        "concept": {"S": line.concept},
                        "cents": {"N": str(line.cents)},
                    }
                }
                for line in receipt.lines
            ]
        },
        "balanceAfterCents": {"N": str(receipt.balance_after_cents)},
        "transactionId": {"S": receipt.transaction_id},
        "chargeId": {"S": receipt.charge_id},
    }
    if receipt.tracking_key:
        item["trackingKey"] = {"S": receipt.tracking_key}
    if receipt.charged_by:
        item["chargedBy"] = {"S": receipt.charged_by}
    if receipt.charged_by_label:
        item["chargedByLabel"] = {"S": receipt.charged_by_label}
    if receipt.demo:
        item["demo"] = {"BOOL": True}
    return item


def folio_item(store_key: dict[str, str], receipt: Receipt) -> dict[str, Any]:
    return {
        "PK": store_key,
        "SK": {"S": f"{FOLIO_PREFIX}{receipt.folio}"},
        "entity": {"S": "Folio"},
        "receiptId": {"S": receipt.id},
    }


def receipt_from_item(item: dict[str, Any]) -> Receipt:
    """`item` ya convertido a valores simples de Python."""
    return Receipt(
        id=item["receiptId"],
        folio=item["folio"],
        customer_id=item["customerId"],
        customer_first_name=item.get("customerFirstName", ""),
        amount_cents=int(item["amountCents"]),
        issued_at=int(item["issuedAt"]),
        paid_at=int(item["paidAt"]),
        channel=Channel(item["channel"]),
        origin=ChargeOrigin(item["origin"]),
        kind=ChargeKind(item["kind"]),
        applied_as=AppliedAs(item["appliedAs"]),
        late=bool(item.get("late", False)),
        lines=tuple(
            ReceiptLine(line["debtId"], line["concept"], int(line["cents"]))
            for line in item.get("lines", [])
        ),
        balance_after_cents=int(item["balanceAfterCents"]),
        transaction_id=item["transactionId"],
        charge_id=item["chargeId"],
        tracking_key=item.get("trackingKey"),
        charged_by=item.get("chargedBy"),
        charged_by_label=item.get("chargedByLabel"),
        demo=bool(item.get("demo", False)),
    )
