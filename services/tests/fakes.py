"""Dobles de prueba y fixtures. Todos los datos son ficticios."""

import base64
import copy
import itertools
import json
from collections.abc import Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from standardwebhooks.webhooks import Webhook

from fiado.application.ports import (
    DEBT_DISPUTED_EVENT,
    PAYMENT_HELD_EVENT,
    CounterEvent,
    Delivery,
    DemoSourceNotAllowed,
    ExceptionNote,
    ExceptionRecord,
    ExceptionStatus,
    IdempotencyKeyUsed,
    InboxResult,
    OutsideClosure,
    PaymentLinkStatus,
    PaymentSource,
    ReceiptPage,
    SettlementConflict,
    StoredPayment,
    TransactionPage,
    counter_event_type,
)
from fiado.application.receive_pey_webhook import ReceivePeyWebhook
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.charges import (
    Charge,
    ChargeKind,
    ChargeOrigin,
    ChargeStatus,
    CustomerChargePending,
)
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, DisputeReason, ForgiveReason, oldest_open_at
from fiado.domain.errors import Conflict, CreditLimitExceeded, NotFound
from fiado.domain.invariants import balance_violations
from fiado.domain.payday import Payday, PayRun, RunResult
from fiado.domain.payments import PaymentNotification
from fiado.domain.receipts import FOLIO_ALPHABET, Receipt, new_folio
from fiado.domain.settings import StoreSettings
from fiado.infrastructure.webhook_verifier import (
    DEFAULT_SECRET_FORMAT,
    SecretFormat,
    StandardWebhooksVerifier,
)

# Secreto ficticio con el formato del estándar: whsec_ + base64.
FAKE_WEBHOOK_SECRET = "whsec_" + base64.b64encode(b"secreto-ficticio-de-pruebas-0001").decode()
FAKE_NOW = 1_800_000_000
# El negocio de la instalación. Las fixtures traen este mismo storeId.
DEFAULT_STORE = "tienda-demo"
_FIXTURES = Path(__file__).parent / "fixtures"

QR_EVENT = "codi_qr_payment_received"
PUSH_EVENT = "codi_pn_payment_received"
LINK_EVENT = "payment_link_status_updated"
BANK_EVENT = "bank_account_updated"


def fixture(name: str, **overrides: Any) -> dict[str, Any]:
    """Carga uno de los cuatro eventos de ejemplo, con cambios opcionales."""
    event = json.loads((_FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    event.update(copy.deepcopy(overrides))
    return event


class InMemoryLedger:
    """Misma semántica que la libreta de DynamoDB, en memoria."""

    def __init__(self) -> None:
        self.customers: dict[str, Customer] = {}
        self.debts: dict[str, Debt] = {}
        self.charges: dict[str, Charge] = {}
        self.idempotency: dict[str, str] = {}
        self.events: list[CounterEvent] = []
        self.receipts: dict[str, Receipt] = {}
        self.outside_closures: list[OutsideClosure] = []
        self.exception_records: dict[str, ExceptionRecord] = {}
        self.settings: StoreSettings | None = None
        self.hits: dict[tuple[str, str, int], int] = {}
        self.pay_runs: dict[tuple[str, str], PayRun] = {}
        self.stored_payments: dict[str, PaymentNotification] = {}
        self.link_seen_writes = 0
        self.reads = 0

    def list_pending_charges(
        self, *, valid_until_at_most: int | None = None, limit: int | None = None
    ) -> Sequence[Charge]:
        pending = sorted(
            (c for c in self.charges.values() if c.status is ChargeStatus.PENDING),
            key=lambda c: (c.valid_until, c.id),
        )
        if valid_until_at_most is not None:
            pending = [c for c in pending if c.valid_until <= valid_until_at_most]
        return pending[:limit] if limit is not None else pending

    def violations(self) -> list[str]:
        """El invariante de saldos sobre lo que hay en memoria."""
        return balance_violations(
            self.customers.values(),
            self.debts.values(),
            self.charges.values(),
            self.receipts.values(),
        )

    def list_exceptions(self) -> Sequence[ExceptionRecord]:
        return sorted(self.exception_records.values(), key=lambda e: (e.created_at, e.id))

    def get_exception(self, exception_id: str) -> ExceptionRecord | None:
        return self.exception_records.get(exception_id)

    def get_payment(self, transaction_id: str) -> PaymentNotification | None:
        return self.stored_payments.get(transaction_id)

    def resolve_exception(self, exception_id: str, *, note: str, by: str, at: int) -> None:
        record = self.exception_records.get(exception_id)
        if record is None or not record.is_open:
            raise Conflict("Ese caso ya estaba resuelto.", "EXCEPTION_NOT_OPEN")
        self.exception_records[exception_id] = replace(
            record,
            status=ExceptionStatus.RESOLVED,
            resolved_at=at,
            resolved_by=by,
            resolution_note=note,
        )

    def list_debts_created_between(self, start: int, end: int) -> Sequence[Debt]:
        return [debt for debt in self.debts.values() if start <= debt.created_at < end]

    def list_exceptions_created_between(self, start: int, end: int) -> Sequence[ExceptionRecord]:
        return [record for record in self.list_exceptions() if start <= record.created_at < end]

    def count_open_exceptions(self, *, before: int | None = None) -> int:
        return sum(
            1
            for record in self.exception_records.values()
            if record.is_open and (before is None or record.created_at < before)
        )

    def get_receipt(self, receipt_id: str) -> Receipt | None:
        return self.receipts.get(receipt_id)

    def find_receipt_by_folio(self, folio: str) -> Receipt | None:
        return next((r for r in self.receipts.values() if r.folio == folio), None)

    def list_customer_receipts(
        self, customer_id: str, *, limit: int, cursor: str | None = None
    ) -> ReceiptPage:
        own = sorted(
            (r for r in self.receipts.values() if r.customer_id == customer_id),
            key=lambda r: (r.issued_at, r.id),
            reverse=True,
        )
        keys = [f"RCPT#{iso(r.issued_at)}#{r.id}" for r in own]
        start = keys.index(cursor) + 1 if cursor in keys else 0
        page = own[start : start + limit]
        more = start + limit < len(own)
        return ReceiptPage(page, keys[start + limit - 1] if more else None)

    def list_receipts_issued_between(self, start: int, end: int) -> Sequence[Receipt]:
        return [r for r in self.receipts.values() if start <= r.issued_at < end]

    def add_customer(self, customer: Customer) -> None:
        self.customers[customer.id] = customer

    def get_settings(self, defaults: StoreSettings) -> StoreSettings:
        return self.settings or defaults

    def put_settings(self, settings: StoreSettings) -> None:
        self.settings = settings

    def _change_customer(self, customer_id: str, **changes: Any) -> Customer:
        if customer_id not in self.customers:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        self.customers[customer_id] = replace(self.customers[customer_id], **changes)
        return self.customers[customer_id]

    def rotate_link(self, customer_id: str, *, at: int) -> Customer:
        current = self.customers.get(customer_id)
        version = (current.link_version if current else 0) + 1
        return self._change_customer(customer_id, link_version=version, link_shared_at=at)

    def set_link_enabled(self, customer_id: str, enabled: bool) -> Customer:
        return self._change_customer(customer_id, link_enabled=enabled)

    def mark_link_shared(self, customer_id: str, *, at: int) -> None:
        self._change_customer(customer_id, link_shared_at=at)

    def mark_link_seen(self, customer_id: str, *, day: str) -> None:
        self.link_seen_writes += 1
        self._change_customer(customer_id, link_last_seen_day=day)

    def set_payday(
        self,
        customer_id: str,
        *,
        payday: Payday | None,
        next_due_date: str | None,
        by: str,
        at: int,
        auto_push: bool,
        consent_by: str | None,
    ) -> Customer:
        changes: dict[str, Any] = {
            "payday": payday,
            "next_due_date": next_due_date if payday else None,
            "payday_set_by": by,
            "payday_set_at": at,
            "auto_push": auto_push,
        }
        if consent_by:
            changes |= {"auto_push_consent_at": at, "auto_push_consent_by": consent_by}
        return self._change_customer(customer_id, **changes)

    def advance_payday(self, customer_id: str, *, from_date: str, to_date: str) -> None:
        if self.customers[customer_id].next_due_date == from_date:
            self._change_customer(customer_id, next_due_date=to_date)

    def list_paydays(self, *, until: str, limit: int | None = None) -> Sequence[Customer]:
        due = sorted(
            (c for c in self.customers.values() if c.next_due_date and c.next_due_date <= until),
            key=lambda c: (c.next_due_date or "", c.id),
        )
        return due[:limit] if limit is not None else due

    def get_pay_run(self, customer_id: str, due_date: str) -> PayRun | None:
        return self.pay_runs.get((customer_id, due_date))

    def _pay_run(self, customer_id: str, due_date: str) -> PayRun:
        return self.pay_runs.get((customer_id, due_date)) or PayRun(customer_id, due_date)

    def claim_auto_attempt(
        self, customer_id: str, due_date: str, *, attempts_before: int, at: int
    ) -> None:
        run = self._pay_run(customer_id, due_date)
        if run.attempts != attempts_before:
            raise Conflict("Otra ejecución ya contó ese intento.", "ATTEMPT_TAKEN")
        self.pay_runs[(customer_id, due_date)] = replace(
            run, attempts=run.attempts + 1, updated_at=at
        )

    def release_auto_attempt(self, customer_id: str, due_date: str, *, at: int) -> None:
        run = self._pay_run(customer_id, due_date)
        if run.attempts > 0:
            self.pay_runs[(customer_id, due_date)] = replace(
                run, attempts=run.attempts - 1, updated_at=at
            )

    def record_pay_run(
        self,
        customer_id: str,
        due_date: str,
        *,
        charge_id: str | None,
        result: RunResult | None,
        at: int,
    ) -> None:
        run = self._pay_run(customer_id, due_date)
        self.pay_runs[(customer_id, due_date)] = replace(
            run,
            last_charge_id=charge_id or run.last_charge_id,
            result=result or run.result,
            updated_at=at,
        )

    def count_hit(self, subject: str, action: str, *, window_start: int, expires_at: int) -> int:
        key = (subject, action, window_start)
        self.hits[key] = self.hits.get(key, 0) + 1
        return self.hits[key]

    def get_customer(self, customer_id: str) -> Customer | None:
        self.reads += 1
        return self.customers.get(customer_id)

    def list_customers(self) -> Sequence[Customer]:
        return list(self.customers.values())

    def add_debt(self, debt: Debt, *, enforce_credit_limit: bool = True) -> None:
        if debt.customer_id not in self.customers:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        customer = self.customers[debt.customer_id]
        limit = customer.credit_limit_cents if enforce_credit_limit else None
        if limit is not None and customer.balance_cents + debt.amount_cents > limit:
            raise CreditLimitExceeded(available_cents=customer.credit_available_cents or 0)
        self.debts[debt.id] = debt
        self._add(debt.customer_id, balance=debt.amount_cents)
        self._refresh_oldest(debt.customer_id)

    def set_credit_limit(self, customer_id: str, limit_cents: int | None) -> Customer:
        return self._change_customer(customer_id, credit_limit_cents=limit_cents)

    def get_debt(self, debt_id: str) -> Debt | None:
        return self.debts.get(debt_id)

    def list_customer_debts(self, customer_id: str) -> Sequence[Debt]:
        own = [debt for debt in self.debts.values() if debt.customer_id == customer_id]
        return sorted(own, key=lambda debt: (debt.created_at, debt.id), reverse=True)

    def list_open_debts(self, customer_id: str) -> Sequence[Debt]:
        own = [d for d in self.list_customer_debts(customer_id) if d.counts_in_balance]
        return sorted(own, key=lambda debt: (debt.created_at, debt.id))

    def cancel_debt(self, debt: Debt, *, at: int, by: str | None = None) -> None:
        current = self._same(debt)
        self.debts[debt.id] = current.cancel(at, by=by)
        self._add(debt.customer_id, balance=-debt.amount_cents)
        self._undispute(current)
        self._refresh_oldest(debt.customer_id)

    def forgive_debt(
        self,
        debt: Debt,
        *,
        by: str,
        at: int,
        reason: ForgiveReason = ForgiveReason.FORGIVEN,
        by_label: str | None = None,
    ) -> None:
        current = self._same(debt)
        if reason is ForgiveReason.SETTLED_OUTSIDE:
            self.debts[debt.id] = current.settle_outside(by=by, at=at)
            self.outside_closures.append(
                OutsideClosure(
                    debt_id=debt.id,
                    customer_id=debt.customer_id,
                    cents=current.remaining_cents,
                    closed_at=at,
                    by=by,
                    by_label=by_label,
                )
            )
        else:
            self.debts[debt.id] = current.forgive(by=by, at=at)
        self._add(debt.customer_id, balance=-current.remaining_cents)
        self._undispute(current)
        self._refresh_oldest(debt.customer_id)

    def list_outside_closures_between(self, start: int, end: int) -> Sequence[OutsideClosure]:
        return [each for each in self.outside_closures if start <= each.closed_at < end]

    def _refresh_oldest(self, customer_id: str) -> None:
        """Lo que el adaptador deja al anotar o cerrar una nota fuera de un pago."""
        own = [debt for debt in self.debts.values() if debt.customer_id == customer_id]
        self._change_customer(customer_id, oldest_open_debt_at=oldest_open_at(own))

    def dispute_debt(
        self, debt: Debt, *, reason: DisputeReason, at: int, customer_name: str
    ) -> None:
        current = self._same(debt)
        self.debts[debt.id] = current.dispute(reason, at=at)
        self._dispute_delta(debt.customer_id, current.remaining_cents, 1)
        moment = datetime.fromtimestamp(at, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.events.append(
            CounterEvent(
                cursor=f"{moment}#DUDA-{debt.id}",
                type=DEBT_DISPUTED_EVENT,
                customer_name=customer_name,
                charge_id="",
                amount_cents=current.remaining_cents,
                created_at=at,
                customer_id=debt.customer_id,
                debt_id=debt.id,
            )
        )

    def withdraw_dispute(self, debt: Debt) -> None:
        current = self._same(debt)
        self.debts[debt.id] = current.withdraw_dispute()
        self._undispute(current)

    def keep_disputed_debt(self, debt: Debt, *, by: str, at: int) -> None:
        current = self._same(debt)
        self.debts[debt.id] = current.keep(by=by, at=at)
        self._undispute(current)

    def _same(self, debt: Debt) -> Debt:
        """La nota guardada, si sigue como se leyó. Si no, la transacción no se escribe."""
        current = self.debts[debt.id]
        if current != debt:
            raise Conflict("La nota cambió.", "DEBT_CHANGED")
        return current

    def _undispute(self, before: Debt) -> None:
        if before.in_dispute:
            self._dispute_delta(before.customer_id, -before.remaining_cents, -1)

    def _dispute_delta(self, customer_id: str, cents: int, count: int) -> None:
        customer = self.customers[customer_id]
        self._change_customer(
            customer_id,
            disputed_cents=customer.disputed_cents + cents,
            disputed_count=customer.disputed_count + count,
        )

    def reserve_charge(self, charge: Charge, *, idempotency_key: str | None) -> None:
        if idempotency_key and idempotency_key in self.idempotency:
            raise IdempotencyKeyUsed(self.idempotency[idempotency_key])
        own = charge.origin is ChargeOrigin.CUSTOMER
        if own and self.customers[charge.customer_id].customer_charge_id:
            raise CustomerChargePending()
        reserved = {a.debt_id: self.debts[a.debt_id].reserve(a.cents) for a in charge.allocations}
        self.debts.update(reserved)
        self._add(charge.customer_id, reserved=charge.amount_cents)
        if own:
            self._change_customer(charge.customer_id, customer_charge_id=charge.id)
        self.charges[charge.id] = charge
        if idempotency_key:
            self.idempotency[idempotency_key] = charge.id

    def find_charge_by_idempotency_key(self, key: str) -> str | None:
        return self.idempotency.get(key)

    def attach_reference(self, charge: Charge) -> None:
        self.charges[charge.id] = replace(
            self.charges[charge.id],
            pey_reference=charge.pey_reference,
            qr_string=charge.qr_string,
            link_url=charge.link_url,
        )

    def close_charge(self, charge: Charge, status: ChargeStatus) -> None:
        self.charges[charge.id] = self.charges[charge.id].closed(status)
        for allocation in charge.allocations:
            self.debts[allocation.debt_id] = self.debts[allocation.debt_id].release(
                allocation.cents
            )
        self._add(charge.customer_id, reserved=-charge.amount_cents)
        if charge.origin is ChargeOrigin.CUSTOMER:
            self._change_customer(charge.customer_id, customer_charge_id=None)

    def get_charge(self, charge_id: str) -> Charge | None:
        return self.charges.get(charge_id)

    def find_charge_by_reference(self, reference: str) -> Charge | None:
        return next((c for c in self.charges.values() if c.pey_reference == reference), None)

    def list_events(self, *, after: str) -> Sequence[CounterEvent]:
        return [event for event in self.events if event.cursor > after]

    def settle(self, stored: StoredPayment, received_at: int) -> None:
        """Lo que hace la transacción que salda. Falla entera si algo cambió."""
        settlement = stored.settlement
        assert settlement is not None
        receipt = settlement.receipt
        current = self.charges.get(settlement.charge.id)
        customer = self.customers.get(settlement.charge.customer_id)
        if current is None or customer is None:
            raise SettlementConflict()
        if settlement.settles_charge and current.status is not ChargeStatus.PENDING:
            raise SettlementConflict()
        if customer.balance_cents != settlement.balance_before:
            raise SettlementConflict()
        if receipt.id in self.receipts or self.find_receipt_by_folio(receipt.folio):
            raise SettlementConflict()
        paid: dict[str, Debt] = {}
        for application in settlement.applications:
            debt = self.debts.get(application.debt_id)
            if debt is None or debt.paid_cents != application.paid_before:
                raise SettlementConflict()
            try:
                held = debt if application.from_reserved else debt.reserve(application.cents)
                paid[debt.id] = held.pay(application.cents, settlement.paid_at)
            except Conflict:
                raise SettlementConflict() from None
        amount = settlement.amount_cents
        if settlement.settles_charge:
            self.charges[current.id] = current.paid(
                transaction_id=stored.payment.transaction_id,
                at=settlement.paid_at,
                receipt_id=receipt.id,
            )
        self.debts.update(paid)
        self._add(
            current.customer_id,
            balance=-amount,
            reserved=-amount if settlement.settles_charge else 0,
        )
        if settlement.settles_charge and current.origin is ChargeOrigin.CUSTOMER:
            self._change_customer(current.customer_id, customer_charge_id=None)
        # Como el adaptador: la fecha de la más vieja es la que trae el pago decidido.
        self._change_customer(current.customer_id, last_paid_at=receipt.issued_at)
        if settlement.moves_oldest:
            self._change_customer(
                current.customer_id, oldest_open_debt_at=settlement.oldest_open_after
            )
        self.receipts[receipt.id] = receipt
        self.events.append(
            CounterEvent(
                cursor=f"{iso(received_at)}#{stored.payment.transaction_id}",
                type=counter_event_type(settlement),
                customer_name=settlement.customer_name,
                charge_id=current.id,
                amount_cents=amount,
                created_at=received_at,
                receipt_id=receipt.id,
                origin=receipt.origin.value,
                partial=receipt.kind is ChargeKind.PARTIAL,
                demo=receipt.demo,
            )
        )

    def _add(self, customer_id: str, *, balance: int = 0, reserved: int = 0) -> None:
        customer = self.customers[customer_id]
        self.customers[customer_id] = replace(
            customer,
            balance_cents=customer.balance_cents + balance,
            reserved_cents=customer.reserved_cents + reserved,
        )


def iso(moment: int) -> str:
    return datetime.fromtimestamp(moment, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class InMemoryPaymentInbox:
    """Misma semántica que el adaptador de DynamoDB, en memoria."""

    def __init__(self, ledger: InMemoryLedger | None = None, *, allow_demo: bool = False) -> None:
        self.ledger = ledger or InMemoryLedger()
        self.allow_demo = allow_demo
        self.deliveries: dict[str, str] = {}
        self.payments: dict[tuple[str, str], StoredPayment] = {}
        self.sources: dict[str, PaymentSource] = {}
        self.exceptions: list[tuple[str, str, ExceptionNote]] = []
        """(storeId, sujeto, nota). El sujeto es el transactionId o WH#<webhook-id>."""

    def record(
        self,
        *,
        delivery: Delivery | None,
        payments: Sequence[StoredPayment],
        source: PaymentSource,
        received_at: int,
        store_id: str,
        delivery_exception: ExceptionNote | None = None,
    ) -> InboxResult:
        if source is PaymentSource.DEMO and not self.allow_demo:
            raise DemoSourceNotAllowed("Esta tabla no guarda pagos de demostración")
        if delivery is not None and delivery.id in self.deliveries:
            return InboxResult(duplicate_delivery=True)
        new = [p for p in payments if (p.store_id, p.payment.transaction_id) not in self.payments]
        # Todo o nada: si un cobro cambió, no se escribe ni la entrega.
        snapshot = copy.deepcopy(self.ledger.__dict__)
        try:
            for stored in new:
                if stored.settlement:
                    self.ledger.settle(stored, received_at)
        except SettlementConflict:
            self.ledger.__dict__.update(snapshot)
            raise
        if delivery is not None:
            self.deliveries[delivery.id] = delivery.event_type
            if delivery_exception:
                self._open_exception(store_id, f"WH#{delivery.id}", delivery_exception, received_at)
        for stored in new:
            self.payments[(stored.store_id, stored.payment.transaction_id)] = stored
            self.ledger.stored_payments[stored.payment.transaction_id] = stored.payment
            self.sources[stored.payment.transaction_id] = source
            if stored.exception:
                self._open_exception(
                    stored.store_id,
                    stored.payment.transaction_id,
                    stored.exception,
                    received_at,
                    stored,
                )
        recorded = tuple(stored.payment.transaction_id for stored in new)
        duplicates = tuple(
            p.payment.transaction_id for p in payments if p.payment.transaction_id not in recorded
        )
        return InboxResult(recorded=recorded, duplicates=duplicates)

    def apply_held(self, stored: StoredPayment, *, exception_id: str, by: str, at: int) -> None:
        key = (stored.store_id, stored.payment.transaction_id)
        record = self.ledger.exception_records.get(exception_id)
        held = self.payments.get(key)
        if record is None or not record.is_open or held is None or held.settlement is not None:
            raise SettlementConflict()
        self.ledger.settle(stored, at)  # todo o nada: si choca no cambia nada
        self.payments[key] = stored
        assert stored.settlement is not None
        note = f"Aplicado al reintentar. Comprobante {stored.settlement.receipt.folio}."
        self.ledger.resolve_exception(exception_id, note=note, by=by, at=at)

    def _open_exception(
        self,
        store_id: str,
        subject: str,
        note: ExceptionNote,
        received_at: int,
        stored: StoredPayment | None = None,
    ) -> None:
        self.exceptions.append((store_id, subject, note))
        exception_id = f"exc-{len(self.exceptions)}"
        payment = stored.payment if stored else None
        self.ledger.exception_records[exception_id] = ExceptionRecord(
            id=exception_id,
            reason=note.reason.value,
            detail=note.detail,
            status=ExceptionStatus.OPEN,
            created_at=received_at,
            amount_cents=payment.amount_cents if payment else None,
            transaction_id=payment.transaction_id if payment else None,
            charge_id=note.charge_id or (payment.charge_id if payment else None),
            channel=payment.channel.value if payment else None,
        )
        tag = payment.transaction_id if payment else subject.replace("WH#", "WH-")
        self.ledger.events.append(
            CounterEvent(
                cursor=f"{iso(received_at)}#REV-{tag}",
                type=PAYMENT_HELD_EVENT,
                customer_name="",
                charge_id="",
                amount_cents=payment.amount_cents if payment else 0,
                created_at=received_at,
            )
        )

    def amounts(self) -> dict[str, int]:
        return {key[1]: stored.payment.amount_cents for key, stored in self.payments.items()}

    def reasons(self) -> list[str]:
        return [note.reason.value for _, _, note in self.exceptions]


def paid_events(ledger: InMemoryLedger) -> list[CounterEvent]:
    """Avisos de pagos aplicados. Un caso «Por revisar» deja su propio aviso, que no es un pago."""
    return [event for event in ledger.events if event.type != PAYMENT_HELD_EVENT]


FAKE_API_KEY_ID = "01LLAVEFICTICIA00000000001"


class Numbers:
    """Identificadores y folios previsibles para las pruebas."""

    def __init__(self) -> None:
        self._ids = itertools.count(1)
        self._folios = itertools.count(1)

    def receipt_id(self, issued_at: int) -> str:
        return f"{issued_at:010x}{next(self._ids):012x}"

    def folio(self) -> str:
        """Un folio válido y distinto cada vez."""
        number, picks = next(self._folios), []
        for _ in range(8):
            number, digit = divmod(number, len(FOLIO_ALPHABET))
            picks.append(FOLIO_ALPHABET[digit])
        return new_folio(lambda _alphabet: picks.pop())


def recorder(
    inbox: InMemoryPaymentInbox,
    api_key_id: str | None = None,
    clock=lambda: FAKE_NOW,
) -> RecordPeyPayments:
    numbers = Numbers()
    return RecordPeyPayments(
        inbox=inbox,
        ledger=inbox.ledger,
        store_id=DEFAULT_STORE,
        clock=clock,
        new_receipt_id=numbers.receipt_id,
        new_folio=numbers.folio,
        api_key_id=lambda: api_key_id,
    )


def webhook_use_case(
    inbox: InMemoryPaymentInbox,
    secret=lambda: FAKE_WEBHOOK_SECRET,
    secret_format: SecretFormat = DEFAULT_SECRET_FORMAT,
):
    return ReceivePeyWebhook(
        verifier=StandardWebhooksVerifier(secret, secret_format), recorder=recorder(inbox)
    )


def signed_request(
    event: dict[str, Any] | str,
    *,
    webhook_id: str = "msg_ficticio_0001",
    secret: str | bytes = FAKE_WEBHOOK_SECRET,
    timestamp: int | None = None,
) -> tuple[bytes, dict[str, str]]:
    """Cuerpo y encabezados firmados como los enviaría pey."""
    body = event if isinstance(event, str) else json.dumps(event)
    moment = datetime.fromtimestamp(timestamp, tz=UTC) if timestamp else datetime.now(tz=UTC)
    headers = {
        "webhook-id": webhook_id,
        "webhook-timestamp": str(int(moment.timestamp())),
        "webhook-signature": Webhook(secret).sign(webhook_id, moment, body),
    }
    return body.encode("utf-8"), headers


class FakePeyGateway:
    """Doble de las consultas de pey para la conciliación."""

    def __init__(
        self,
        *,
        qr_pages: Sequence[TransactionPage] = (),
        transactions: Mapping[str, Mapping[str, Any]] | None = None,
        links: Mapping[str, PaymentLinkStatus] | None = None,
    ) -> None:
        self._qr_pages = list(qr_pages)
        self._transactions = dict(transactions or {})
        self._links = dict(links or {})
        self.calls: list[tuple[str, str, str | None]] = []

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None):
        self.calls.append(("qr", qr_id, next_token))
        return self._qr_pages[len([c for c in self.calls if c[0] == "qr"]) - 1]

    def get_transaction(self, transaction_id: str):
        self.calls.append(("transaction", transaction_id, None))
        return self._transactions[transaction_id]

    def get_payment_link(self, payment_link_id: str):
        self.calls.append(("link", payment_link_id, None))
        return self._links[payment_link_id]


def tampered(token: str) -> str:
    """El mismo token con la firma alterada en su último carácter."""
    return token[:-1] + ("B" if token.endswith("A") else "A")
