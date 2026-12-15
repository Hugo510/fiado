"""Forma de las respuestas de la API. El filtro por rol ocurre aquí, en el servidor.

El empleado ve el saldo y lo disponible de cada cliente, que necesita para
cobrar una parte. No recibe el celular completo, y las sumas de varios clientes
(el corte y el total por cobrar) son solo del dueño.
"""

from typing import Any

from fiado.application.customers import CustomerDebts
from fiado.application.dashboard import Dashboard
from fiado.application.disputes import DisputeList
from fiado.application.exceptions import ExceptionTray, ExceptionView
from fiado.application.links import AccountLink
from fiado.application.paydays import TodayEntry, TodayList
from fiado.application.ports import CounterEvent, ReceiptPage
from fiado.application.public_account import (
    OwnCharge,
    OwnReceipt,
    PublicAccount,
    VerifiedReceipt,
)
from fiado.application.summary import DaySummary
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer, is_seed_phone
from fiado.domain.debts import Debt
from fiado.domain.payday import LAST_DAY, Frequency
from fiado.domain.receipts import Receipt
from fiado.domain.roles import Actor
from fiado.domain.settings import StoreSettings
from fiado.domain.stores import ACTIVATION_NOTICE, Store


def customer(item: Customer, actor: Actor) -> dict[str, Any]:
    view: dict[str, Any] = {
        "id": item.id,
        "name": item.name,
        "phoneMasked": item.masked_phone,
        # Cliente de ejemplo de la siembra: la app no le ofrece mandar el cobro al celular.
        "examplePhone": is_seed_phone(item.phone),
        "owes": item.owes,
        "balanceCents": item.balance_cents,
        "reservedCents": item.reserved_cents,
        "availableCents": item.available_cents,
        "disputedCents": item.disputed_cents,
        "disputedCount": item.disputed_count,
        "payday": payday(item),
        # El empleado también ve cuánto le queda: es lo que le impide pasarse.
        "creditLimitCents": item.credit_limit_cents,
        "creditAvailableCents": item.credit_available_cents,
        "nearCreditLimit": item.near_credit_limit,
    }
    if actor.is_owner:
        view |= {
            "phone": item.phone,
            "createdAt": item.created_at,
            "oldestOpenDebtAt": item.oldest_open_debt_at,
            "lastPaidAt": item.last_paid_at,
        }
    return view


def payday(item: Customer) -> dict[str, Any] | None:
    """Su día de pago. El último día del mes viaja como `"LAST"`; la quincena, sin día."""
    chosen = item.payday
    if chosen is None:
        return None
    day: int | str | None = chosen.day
    if chosen.frequency is Frequency.MONTHLY and chosen.day is None:
        day = LAST_DAY
    return {
        "frequency": chosen.frequency.value,
        "day": day,
        "nextDueDate": item.next_due_date,
        "autoPush": item.auto_push,
        "autoPushConsentAt": item.auto_push_consent_at,
    }


def today_entry(item: TodayEntry, actor: Actor) -> dict[str, Any]:
    return {
        "customer": customer(item.customer, actor),
        "status": item.status.value,
        "scheduledHour": item.scheduled_hour,
        "attempts": item.attempts,
        "sentAt": item.sent_at,
        "paidAt": item.paid_at,
        "charge": charge(item.charge) if item.charge else None,
    }


def today_list(item: TodayList, actor: Actor) -> dict[str, Any]:
    """«Hoy cobran»: a quién le toca hoy, con lo que pasó con su cobro."""
    return {"date": item.date, "entries": [today_entry(each, actor) for each in item.entries]}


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
        "forgiveReason": item.forgive_reason.value if item.forgive_reason else None,
        "createdAt": item.created_at,
        "closedAt": item.closed_at,
        "dispute": dispute(item),
    }


def dispute(item: Debt) -> dict[str, Any] | None:
    """La duda de una nota, como la ve la tienda. `None` si nunca la tuvo."""
    if item.disputed_at is None:
        return None
    return {
        "open": item.in_dispute,
        "at": item.disputed_at,
        "reason": item.dispute_reason.value if item.dispute_reason else None,
        "cents": item.disputed_cents,
        "resolvedAt": item.dispute_resolved_at,
        "resolution": item.dispute_resolution.value if item.dispute_resolution else None,
        "resolvedBy": item.dispute_resolved_by,
    }


def public_debt(item: Debt) -> dict[str, Any]:
    """Una nota como la ve su cliente: sin quién la anotó ni quién resolvió su duda."""
    resolved = item.dispute_resolved_at is not None
    return {
        "id": item.id,
        "concept": item.concept,
        "createdAt": item.created_at,
        "amountCents": item.amount_cents,
        "remainingCents": item.remaining_cents,
        "inCharge": item.reserved_cents > 0,
        "dispute": (
            None
            if item.disputed_at is None
            else {
                "open": item.in_dispute,
                "reason": item.dispute_reason.value if item.dispute_reason else None,
                "resolution": (
                    item.dispute_resolution.value if resolved and item.dispute_resolution else None
                ),
            }
        ),
    }


def dispute_list(item: DisputeList, actor: Actor) -> dict[str, Any]:
    """«Notas en duda»: cada nota con su cliente. El total es de una sola lista."""
    return {
        "count": len(item.entries),
        "totalCents": item.total_cents,
        "disputes": [
            {"customer": customer(each.customer, actor), "debt": debt(each.debt)}
            for each in item.entries
        ],
    }


def customer_debts(item: CustomerDebts, actor: Actor) -> dict[str, Any]:
    return {
        "customer": customer(item.customer, actor),
        "debts": [debt(each) for each in item.debts],
        "pendingCharges": [charge(each) for each in item.pending_charges],
        "heldChargeIds": sorted(item.held_charge_ids),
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
        "customerId": item.customer_id,
        "debtId": item.debt_id,
        "partial": item.partial,
        "demo": item.demo,
    }


def receipt(item: Receipt, store_name: str, share_token: str | None = None) -> dict[str, Any]:
    """El comprobante como lo ve la tienda: con las notas y el saldo que queda."""
    return {
        "shareToken": share_token,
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
        # Un pago simulado nunca se presenta como confirmado por CoDi.
        "demo": item.demo,
    }


def receipt_page(item: ReceiptPage, store_name: str) -> dict[str, Any]:
    return {
        "receipts": [receipt(each, store_name) for each in item.receipts],
        "nextCursor": item.next_cursor,
    }


def account_link(item: AccountLink) -> dict[str, Any]:
    """El enlace de Mi cuenta para compartir. El sitio arma la dirección completa."""
    return {
        "token": item.token,
        "path": f"/mi-cuenta/#t={item.token}",
        "enabled": item.enabled,
        "publicAccountEnabled": item.public_account_enabled,
    }


def settings(item: StoreSettings) -> dict[str, Any]:
    return {
        "storeName": item.store_name,
        "timezone": item.timezone,
        "publicAccountEnabled": item.public_account_enabled,
        "minPartialCents": item.min_partial_cents,
        "linkIdleDays": item.link_idle_days,
        "paydayHour": item.payday_hour,
        "paydayRetryHour": item.payday_retry_hour,
        "paydayPushValiditySeconds": item.payday_push_validity_seconds,
        "paymentLinkEnabled": item.payment_link_enabled,
        "creditLimitsEnabled": item.credit_limits_enabled,
    }


def public_account(item: PublicAccount, *, demo: bool = False) -> dict[str, Any]:
    """Mi cuenta: solo lo del cliente. Sin celular completo, sin quién anotó, sin ids ajenos."""
    return {
        "store": {"name": item.store_name, "demo": demo},
        "customer": {
            "firstName": item.customer.first_name,
            "phoneLast4": item.customer.phone[-4:],
            "balanceCents": item.customer.balance_cents,
            "reservedCents": item.customer.reserved_cents,
            "availableCents": item.customer.available_cents,
            "disputedCents": item.customer.disputed_cents,
            "payday": payday(item.customer),
            "creditLimitCents": item.customer.credit_limit_cents,
            "creditAvailableCents": item.customer.credit_available_cents,
        },
        "debts": [public_debt(each) for each in item.debts],
        "pendingCharges": [
            {
                "id": each.id,
                "amountCents": each.amount_cents,
                "channel": each.channel.value,
                "kind": each.kind.value,
                "origin": each.origin.value,
                "validUntil": each.valid_until,
            }
            for each in item.pending_charges
        ],
        "ownChargeId": item.own_charge.id if item.own_charge else None,
        "minPartialCents": item.min_partial_cents,
        "receipts": [
            {
                "id": each.id,
                "folio": each.folio,
                "amountCents": each.amount_cents,
                "issuedAt": each.issued_at,
                "kind": each.kind.value,
                "origin": each.origin.value,
                "late": each.late,
                "demo": each.demo,
            }
            for each in item.receipts
        ],
    }


def own_charge(item: OwnCharge) -> dict[str, Any]:
    """El cobro del cliente, como lo ve al pagar desde su celular. Sin notas ni ids ajenos."""
    found = item.charge
    return {
        "id": found.id,
        "amountCents": found.amount_cents,
        "channel": found.channel.value,
        "kind": found.kind.value,
        "origin": found.origin.value,
        "truncated": found.truncated,
        "status": found.status.value,
        "createdAt": found.created_at,
        "validUntil": found.valid_until,
        "paidAt": found.paid_at,
        "receiptId": found.receipt_id,
        "qrString": found.qr_string,
        "phoneLast4": item.phone_last4,
    }


def own_receipt(item: OwnReceipt) -> dict[str, Any]:
    """El comprobante completo, como lo ve su cliente en Mi cuenta."""
    found = item.receipt
    return {
        "id": found.id,
        "folio": found.folio,
        "storeName": item.store_name,
        "customerFirstName": found.customer_first_name,
        "amountCents": found.amount_cents,
        "issuedAt": found.issued_at,
        "channel": found.channel.value,
        "origin": found.origin.value,
        "kind": found.kind.value,
        "late": found.late,
        "demo": found.demo,
        "lines": [{"concept": line.concept, "cents": line.cents} for line in found.lines],
        "balanceAfterCents": found.balance_after_cents,
        "trackingKey": found.tracking_key,
        "shareToken": item.share_token,
    }


def verified_receipt(item: VerifiedReceipt) -> dict[str, Any]:
    """Comprobación pública: lo mínimo. Nunca las notas ni el saldo."""
    found = item.receipt
    return {
        "folio": found.folio,
        "issuedAt": found.issued_at,
        "amountCents": found.amount_cents,
        "storeName": item.store_name,
        "customerFirstName": found.customer_first_name,
        "channel": found.channel.value,
        "late": found.late,
        "demo": found.demo,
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
        "simulatedCents": item.simulated_cents,
        "simulatedCount": item.simulated_count,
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
                "demo": payment.demo,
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
        "customerId": item.customer_id,
        "expectedCents": item.expected_cents,
        "resolvedAt": record.resolved_at,
        "resolutionNote": record.resolution_note,
    }


def exception_tray(item: ExceptionTray) -> dict[str, Any]:
    return {
        "open": [exception(each) for each in item.open],
        "resolved": [exception(each) for each in item.resolved],
    }


def dashboard(item: Dashboard, actor: Actor) -> dict[str, Any]:
    """«Fiado en la calle». De las personas de la tienda solo sale su etiqueta."""
    return {
        "date": item.date,
        "totalCents": item.total_cents,
        "owingCustomers": item.owing_customers,
        "aging": [
            {"bucket": each.key, "cents": each.cents, "customers": each.customers}
            for each in item.aging
        ],
        "topDebtors": [
            {
                "customer": customer(each.customer, actor),
                "ageDays": each.age_days,
                "lastPaidAt": each.customer.last_paid_at,
            }
            for each in item.top_debtors
        ],
        "week": [
            {
                "date": each.date,
                "notedCents": each.noted_cents,
                "collectedCents": each.collected_cents,
            }
            for each in item.week
        ],
        "weekNotedCents": item.week_noted_cents,
        "weekCollectedCents": item.week_collected_cents,
        "collectedByOrigin": dict(item.collected_by_origin),
        "people": [
            {
                "label": each.label,
                "notedCount": each.noted_count,
                "notedCents": each.noted_cents,
                "chargedCount": each.charged_count,
                "chargedCents": each.charged_cents,
            }
            for each in item.people
        ],
        "disputes": {"count": item.disputed_count, "cents": item.disputed_cents},
        "closures": [
            {
                "days": each.days,
                "codiCents": each.codi_cents,
                "outsideCents": each.outside_cents,
                "outsideCount": each.outside_count,
                "codiPercent": each.codi_percent,
                "outsidePercent": each.outside_percent,
            }
            for each in item.closures
        ],
    }


def bank_account(store: Store | None) -> dict[str, Any] | None:
    """La cuenta para cobrar de una tienda dada de alta: nunca la CLABE ni el id de pey."""
    if store is None:
        return None
    account = store.bank_account
    return {
        "clabeLast4": account.clabe_last4,
        "status": account.status.value,
        "canCollect": account.can_collect,
        "registeredAt": account.registered_at,
        "checkedAt": account.checked_at,
        "activatedAt": account.activated_at,
        "notice": None if account.settled else ACTIVATION_NOTICE,
    }
