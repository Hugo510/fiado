"""Forma de las respuestas de la API. El filtro por rol ocurre aquí, en el servidor.

El empleado ve quién debe y quién pagó, nunca dinero acumulado: no recibe el
saldo del cliente ni su celular completo.
"""

from typing import Any

from fiado.application.customers import CustomerDebts
from fiado.application.exceptions import ExceptionTray, ExceptionView
from fiado.application.ports import CounterEvent
from fiado.application.summary import DaySummary
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.roles import Actor


def customer(item: Customer, actor: Actor) -> dict[str, Any]:
    view: dict[str, Any] = {
        "id": item.id,
        "name": item.name,
        "phoneMasked": item.masked_phone,
        "owes": item.owes,
    }
    if actor.is_owner:
        view |= {
            "phone": item.phone,
            "balanceCents": item.balance_cents,
            "createdAt": item.created_at,
        }
    return view


def debt(item: Debt) -> dict[str, Any]:
    return {
        "id": item.id,
        "customerId": item.customer_id,
        "concept": item.concept,
        "amountCents": item.amount_cents,
        "status": item.status.value,
        "createdAt": item.created_at,
        "closedAt": item.closed_at,
        "chargeId": item.charge_id if item.counts_in_balance else None,
    }


def customer_debts(item: CustomerDebts, actor: Actor) -> dict[str, Any]:
    return {
        "customer": customer(item.customer, actor),
        "debts": [debt(each) for each in item.debts],
    }


def charge(item: Charge) -> dict[str, Any]:
    return {
        "id": item.id,
        "customerId": item.customer_id,
        "debtIds": list(item.debt_ids),
        "amountCents": item.amount_cents,
        "channel": item.channel.value,
        "status": item.status.value,
        "createdAt": item.created_at,
        "validUntil": item.valid_until,
        "paidAt": item.paid_at,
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
    }


def summary(item: DaySummary) -> dict[str, Any]:
    return {
        "date": item.date,
        "isToday": item.is_today,
        "collectedCents": item.collected_cents,
        "collectedCount": item.collected_count,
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
