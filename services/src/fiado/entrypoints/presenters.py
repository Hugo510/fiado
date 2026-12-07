"""Forma de las respuestas de la API. El filtro por rol ocurre aquí, en el servidor.

El empleado ve el saldo y lo disponible de cada cliente, que necesita para
cobrar una parte. No recibe el celular completo, y las sumas de varios clientes
(el corte y el total por cobrar) son solo del dueño.
"""

from typing import Any

from fiado.application.customers import CustomerDebts
from fiado.application.exceptions import ExceptionTray, ExceptionView
from fiado.application.ports import CounterEvent, ReceiptPage
from fiado.application.summary import DaySummary
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.receipts import Receipt
from fiado.domain.roles import Actor


def customer(item: Customer, actor: Actor) -> dict[str, Any]:
    view: dict[str, Any] = {
        "id": item.id,
        "name": item.name,
        "phoneMasked": item.masked_phone,
        "owes": item.owes,
        "balanceCents": item.balance_cents,
        "reservedCents": item.reserved_cents,
        "availableCents": item.available_cents,
    }
    if actor.is_owner:
        view |= {"phone": item.phone, "createdAt": item.created_at}
    return view


def debt(item: Debt) -> dict[str, Any]:
    return {
        "id": item.id,
        "customerId": item.customer_id,
        "concept": item.concept,
        "amountCents": item.amount_cents,
        "paidCents": item.paid_cents,
        "reservedCents": item.reserved_cents,
        "forgivenCents": item.forgiven_cents,
        "remainingCents": item.remaining_cents,
        "availableCents": item.available_cents,
        "status": item.status.value,
        "createdAt": item.created_at,
        "closedAt": item.closed_at,
    }


def customer_debts(item: CustomerDebts, actor: Actor) -> dict[str, Any]:
    return {
        "customer": customer(item.customer, actor),
        "debts": [debt(each) for each in item.debts],
        "pendingCharges": [charge(each) for each in item.pending_charges],
    }


def charge(item: Charge) -> dict[str, Any]:
    return {
        "id": item.id,
        "customerId": item.customer_id,
        "debtIds": list(item.debt_ids),
        "allocations": [
            {"debtId": allocation.debt_id, "cents": allocation.cents}
            for allocation in item.allocations
        ],
        "amountCents": item.amount_cents,
        "origin": item.origin.value,
        "kind": item.kind.value,
        "truncated": item.truncated,
        "channel": item.channel.value,
        "status": item.status.value,
        "createdAt": item.created_at,
        "validUntil": item.valid_until,
        "paidAt": item.paid_at,
        "receiptId": item.receipt_id,
        "qrString": item.qr_string,
        "linkUrl": item.link_url,
    }


def event(item: CounterEvent) -> dict[str, Any]:
    return {
        "cursor": item.cursor,
        "type": item.type,
        "customerName": item.customer_name,
        "chargeId": item.charge_id,
        "amountCents": item.amount_cents,
        "createdAt": item.created_at,
        "receiptId": item.receipt_id,
        "origin": item.origin,
    }


def receipt(item: Receipt, store_name: str) -> dict[str, Any]:
    """El comprobante como lo ve la tienda: con las notas y el saldo que queda."""
    return {
        "id": item.id,
        "folio": item.folio,
        "storeName": store_name,
        "customerId": item.customer_id,
        "customerFirstName": item.customer_first_name,
        "amountCents": item.amount_cents,
        "issuedAt": item.issued_at,
        "paidAt": item.paid_at,
        "channel": item.channel.value,
        "origin": item.origin.value,
        "kind": item.kind.value,
        "appliedAs": item.applied_as.value,
        "late": item.late,
        "lines": [
            {"debtId": line.debt_id, "concept": line.concept, "cents": line.cents}
            for line in item.lines
        ],
        "balanceAfterCents": item.balance_after_cents,
        "chargeId": item.charge_id,
        "trackingKey": item.tracking_key,
    }


def receipt_page(item: ReceiptPage, store_name: str) -> dict[str, Any]:
    return {
        "receipts": [receipt(each, store_name) for each in item.receipts],
        "nextCursor": item.next_cursor,
    }


def summary(item: DaySummary) -> dict[str, Any]:
    return {
        "date": item.date,
        "isToday": item.is_today,
        "collectedCents": item.collected_cents,
        "collectedCount": item.collected_count,
        "collectedByOrigin": dict(item.collected_by_origin),
        "partialCount": item.partial_count,
        "notedCents": item.noted_cents,
        "notedCount": item.noted_count,
        "exceptionCents": item.exception_cents,
        "exceptionCount": item.exception_count,
        "outstandingCents": item.outstanding_cents,
        "owingCustomers": item.owing_customers,
        "openExceptions": item.open_exceptions,
        "payments": [
            {
                "transactionId": payment.transaction_id,
                "amountCents": payment.amount_cents,
                "channel": payment.channel,
                "paidAt": payment.paid_at,
                "settled": payment.settled,
                "customerName": payment.customer_name,
                "exceptionReason": payment.exception_reason,
                "receiptId": payment.receipt_id,
                "folio": payment.folio,
                "origin": payment.origin,
                "late": payment.late,
            }
            for payment in item.payments
        ],
    }


def exception(item: ExceptionView) -> dict[str, Any]:
    record = item.record
    return {
        "id": record.id,
        "reason": record.reason,
        "detail": record.detail,
        "status": record.status.value,
        "createdAt": record.created_at,
        "amountCents": record.amount_cents,
        "channel": record.channel,
        "transactionId": record.transaction_id,
        "chargeId": record.charge_id,
        "customerName": item.customer_name,
        "resolvedAt": record.resolved_at,
        "resolutionNote": record.resolution_note,
    }


def exception_tray(item: ExceptionTray) -> dict[str, Any]:
    return {
        "open": [exception(each) for each in item.open],
        "resolved": [exception(each) for each in item.resolved],
    }
