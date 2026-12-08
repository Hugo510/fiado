"""Registro de pagos de pey. Es el único camino por el que un pago entra al sistema.

El webhook y la conciliación terminan aquí, de modo que un mismo pago tiene el
mismo efecto sin importar por dónde llegó ni cuántas veces. Para cada pago se
localiza su cobro, el dominio decide si lo salda o va a excepciones, y todo se
escribe en una sola transacción.
"""

from collections.abc import Callable, Sequence

from fiado.application.ports import (
    Delivery,
    DemoSourceNotAllowed,
    ExceptionNote,
    ExceptionReason,
    InboxResult,
    Ledger,
    NoteApplication,
    PaymentInbox,
    PaymentSource,
    Settlement,
    SettlementConflict,
    StoredPayment,
)
from fiado.application.telemetry import (
    LATE_PAYMENT_APPLIED,
    PAYMENT_EXCEPTION,
    PAYMENT_SETTLED,
    NoTelemetry,
    Telemetry,
)
from fiado.domain.charges import Allocation, Charge, ChargeKind, ChargeOrigin
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, oldest_open_at
from fiado.domain.errors import Conflict, NotFound
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.receipts import AppliedAs, Receipt, ReceiptLine
from fiado.domain.roles import Actor
from fiado.domain.settlement import (
    ApplyToBalance,
    BalanceApplication,
    Reject,
    apply_to_balance,
    decide,
)

MAX_ATTEMPTS = 3
"""Vueltas ante algo que cambió mientras se escribía (dos pagos a la vez, un
fiado nuevo del mismo cliente o un folio que ya existía)."""


class RecordPeyPayments:
    def __init__(
        self,
        *,
        inbox: PaymentInbox,
        ledger: Ledger,
        store_id: str,
        clock: Callable[[], int],
        new_receipt_id: Callable[[int], str],
        new_folio: Callable[[], str],
        api_key_id: Callable[[], str | None] = lambda: None,
        telemetry: Telemetry | None = None,
        demo_mode: bool = False,
    ) -> None:
        self._demo_mode = demo_mode
        self._telemetry = telemetry or NoTelemetry()
        self._inbox = inbox
        self._ledger = ledger
        self._store_id = store_id
        self._clock = clock
        self._new_receipt_id = new_receipt_id
        self._new_folio = new_folio
        self._api_key_id = api_key_id

    def execute(
        self,
        payments: Sequence[PaymentNotification],
        *,
        source: PaymentSource,
        delivery: Delivery | None = None,
    ) -> InboxResult:
        self._require_demo(source, payments)
        if delivery is None and not payments:
            return InboxResult()
        # Un mismo transactionId repetido en la entrada cuenta una sola vez.
        unique = {payment.transaction_id: payment for payment in reversed(payments)}
        remaining = list(reversed(unique.values()))
        recorded: list[str] = []
        duplicates: list[str] = []
        # Cada transacción mueve a lo más un pago por cliente: así cada pago se
        # decide sobre lo que dejó el anterior (el segundo pago de un mismo
        # cobro ya lo encuentra pagado). La entrega se escribe en la última:
        # si el proceso se cae a la mitad, pey reintenta, los pagos ya escritos
        # salen como repetidos y los demás se registran.
        while True:
            result, remaining = self._record_next(remaining, source, delivery)
            if result.duplicate_delivery:
                return result
            recorded += result.recorded
            duplicates += result.duplicates
            if not remaining:
                return InboxResult(recorded=tuple(recorded), duplicates=tuple(duplicates))

    def _require_demo(self, source: PaymentSource, payments: Sequence[PaymentNotification]) -> None:
        """Un pago de demostración solo existe en la tienda de demostración, y solo
        por el camino de demostración: ni el webhook ni la conciliación lo traen."""
        simulated = any(payment.demo for payment in payments)
        if (source is PaymentSource.DEMO or simulated) and not self._demo_mode:
            raise DemoSourceNotAllowed("Este despliegue no registra pagos de demostración")
        if payments and (source is PaymentSource.DEMO) != all(p.demo for p in payments):
            raise DemoSourceNotAllowed("Un pago simulado y uno real no llegan por el mismo camino")

    def record_malformed(self, delivery: Delivery, detail: str) -> InboxResult:
        """Guarda una entrega firmada que no se pudo interpretar y abre su excepción.

        La entrega queda marcada como vista, de modo que un reintento de pey no
        abre la excepción dos veces.
        """
        result = self._inbox.record(
            delivery=delivery,
            payments=[],
            source=PaymentSource.WEBHOOK,
            received_at=self._clock(),
            store_id=self._store_id,
            delivery_exception=ExceptionNote(ExceptionReason.MALFORMED_EVENT, detail),
        )
        if not result.duplicate_delivery:
            reason = ExceptionReason.MALFORMED_EVENT.value
            self._telemetry.count(PAYMENT_EXCEPTION, reason=reason)
        return result

    def _record_next(
        self,
        payments: Sequence[PaymentNotification],
        source: PaymentSource,
        delivery: Delivery | None,
    ) -> tuple[InboxResult, list[PaymentNotification]]:
        """Escribe los pagos que caben en una transacción y devuelve los que faltan."""
        for _ in range(MAX_ATTEMPTS):
            now = self._clock()
            try:
                batch, rest = self._decide_batch(payments, now)
                result = self._inbox.record(
                    delivery=None if rest else delivery,
                    payments=batch,
                    source=source,
                    received_at=now,
                    store_id=self._store_id,
                )
                self._measure(batch, result)
                return result, rest
            except SettlementConflict:
                # Algo cambió entre la lectura y la escritura. Se vuelve a leer
                # y a decidir: el pago puede ser ahora adicional o repetido.
                continue
        return self._record_first_or_hold(payments, source, delivery)

    def _record_first_or_hold(
        self,
        payments: Sequence[PaymentNotification],
        source: PaymentSource,
        delivery: Delivery | None,
    ) -> tuple[InboxResult, list[PaymentNotification]]:
        """Se agotaron las vueltas: el dinero ya llegó y el pago no se puede perder.

        Si el lote traía varios pagos, el primero se intenta una vez solo, por
        si el choque era de otro. Si aun así choca, se guarda sin tocar notas y
        va a «Por revisar» con `SETTLEMENT_CONFLICT`, desde donde el dueño
        puede reintentar aplicarlo. Los demás siguen su camino normal.
        """
        first, rest = payments[0], list(payments[1:])
        last_delivery = None if rest else delivery
        now = self._clock()
        if rest:
            try:
                batch = [self._decide(first, now)]
                result = self._inbox.record(
                    delivery=last_delivery,
                    payments=batch,
                    source=source,
                    received_at=now,
                    store_id=self._store_id,
                )
                self._measure(batch, result)
                return result, rest
            except SettlementConflict:
                pass
        charge = self._locate(first)
        note = ExceptionNote(
            ExceptionReason.SETTLEMENT_CONFLICT,
            f"Las notas del cliente cambiaron en los {MAX_ATTEMPTS} intentos de aplicar el pago",
            charge.id if charge else first.charge_id,
        )
        held = [StoredPayment(self._store_id, first, exception=note)]
        # Sin `settlement` la escritura solo depende de que el pago sea nuevo.
        result = self._inbox.record(
            delivery=last_delivery,
            payments=held,
            source=source,
            received_at=now,
            store_id=self._store_id,
        )
        self._measure(held, result)
        return result, rest

    def retry_held(self, actor: Actor, exception_id: str) -> None:
        """«Reintentar aplicar»: vuelve a decidir un pago guardado por `SETTLEMENT_CONFLICT`.

        Pasa por la misma decisión que un pago recién llegado. Si ahora sí se
        puede aplicar, salda, nace su comprobante y el caso se cierra, todo en
        una transacción. Si ya no se puede (por ejemplo, el cliente ya no debe
        tanto), el caso sigue abierto y el dueño lo resuelve con su nota.
        """
        actor.require_owner()
        record = self._ledger.get_exception(exception_id)
        if record is None:
            raise NotFound("No encontramos ese caso.", "EXCEPTION_NOT_FOUND")
        if not record.is_open:
            raise Conflict("Ese caso ya estaba resuelto.", "EXCEPTION_NOT_OPEN")
        retryable = record.reason == ExceptionReason.SETTLEMENT_CONFLICT.value
        payment = (
            self._ledger.get_payment(record.transaction_id)
            if retryable and record.transaction_id
            else None
        )
        if payment is None:
            raise Conflict("Este caso no se puede volver a aplicar.", "NOT_RETRYABLE")
        if payment.demo and not self._demo_mode:
            raise DemoSourceNotAllowed("Este despliegue no registra pagos de demostración")
        for _ in range(MAX_ATTEMPTS):
            now = self._clock()
            try:
                stored = self._decide(payment, now)
                if stored.settlement is None:
                    raise Conflict(
                        "El pago ya no se puede aplicar solo a las notas del cliente. "
                        "Revísalo con tu cliente y cierra el caso con una nota.",
                        "CANNOT_APPLY",
                    )
                self._inbox.apply_held(stored, exception_id=record.id, by=actor.user_id, at=now)
            except SettlementConflict:
                continue
            receipt = stored.settlement.receipt
            self._telemetry.count(PAYMENT_SETTLED, origin=receipt.origin.value)
            if receipt.applied_as is AppliedAs.LATE:
                self._telemetry.count(LATE_PAYMENT_APPLIED)
            return
        raise Conflict(
            "Las notas de este cliente siguen cambiando. Intenta de nuevo en un momento.",
            "STILL_CONFLICT",
        )

    def _measure(self, batch: Sequence[StoredPayment], result: InboxResult) -> None:
        """Cuenta solo los pagos que esta escritura registró: un repetido no cuenta."""
        new = set(result.recorded)
        for stored in batch:
            if stored.payment.transaction_id not in new:
                continue
            if stored.exception is not None:
                self._telemetry.count(PAYMENT_EXCEPTION, reason=stored.exception.reason.value)
            if stored.settlement is not None:
                receipt = stored.settlement.receipt
                self._telemetry.count(PAYMENT_SETTLED, origin=receipt.origin.value)
                if receipt.applied_as is AppliedAs.LATE:
                    self._telemetry.count(LATE_PAYMENT_APPLIED)

    def _decide_batch(
        self, payments: Sequence[PaymentNotification], now: int
    ) -> tuple[list[StoredPayment], list[PaymentNotification]]:
        batch: list[StoredPayment] = []
        touched: set[str] = set()
        for position, payment in enumerate(payments):
            stored = self._decide(payment, now)
            if stored.settlement:
                customer_id = stored.settlement.charge.customer_id
                if customer_id in touched:
                    # Otro pago de este cliente va antes: este se decide después.
                    return batch, list(payments[position:])
                touched.add(customer_id)
            batch.append(stored)
        return batch, []

    def _decide(self, payment: PaymentNotification, now: int) -> StoredPayment:
        # Una instalación atiende un solo negocio. La llave del pago es siempre
        # la del negocio configurado: así el mismo transactionId cae en el mismo
        # registro llegue con metadata, sin ella o con una metadata ajena.
        decision = decide(
            payment,
            self._locate(payment),
            store_id=self._store_id,
            api_key_id=self._api_key_id(),
            now=now,
        )
        customer: Customer | None = None
        if isinstance(decision, ApplyToBalance):
            customer = self._ledger.get_customer(decision.charge.customer_id)
            open_debts = self._ledger.list_open_debts(customer.id) if customer else ()
            decision = apply_to_balance(decision, payment, customer, open_debts)
        if isinstance(decision, Reject):
            note = ExceptionNote(decision.reason, decision.detail, decision.charge_id)
            return StoredPayment(self._store_id, payment, exception=note)

        charge = decision.charge
        customer = customer or self._ledger.get_customer(charge.customer_id)
        if customer is None:
            raise SettlementConflict()
        paid_at = payment.date_paid_seconds or now
        if isinstance(decision, BalanceApplication):
            allocations = decision.allocations
            applied_as = AppliedAs.ADDITIONAL if decision.additional else AppliedAs.LATE
            # Un pago adicional llega dentro de la vigencia del código; el tardío no.
            late = not decision.additional
            covers_all = payment.amount_cents >= customer.available_cents
            kind = ChargeKind.FULL if covers_all else ChargeKind.PARTIAL
        else:
            allocations = charge.allocations
            applied_as, late, kind = AppliedAs.CHARGE, decision.late, charge.kind
        from_reserved = applied_as is AppliedAs.CHARGE
        applied = [self._apply(a, paid_at, from_reserved=from_reserved) for a in allocations]
        # Solo hay trabajo si el pago cierra la nota abierta más vieja del cliente.
        closing = {
            application.debt_id: debt for application, _, debt in applied if application.completes
        }
        oldest = customer.oldest_open_debt_at
        moves_oldest = bool(closing) and (
            oldest is None or any(debt.created_at <= oldest for debt in closing.values())
        )
        oldest_after = (
            oldest_open_at(self._ledger.list_open_debts(customer.id), closing)
            if moves_oldest
            else None
        )
        counter = charge.origin is ChargeOrigin.COUNTER
        receipt = Receipt(
            id=self._new_receipt_id(now),
            folio=self._new_folio(),
            customer_id=customer.id,
            customer_first_name=customer.first_name,
            amount_cents=payment.amount_cents,
            issued_at=now,
            paid_at=paid_at,
            channel=payment.channel,
            origin=charge.origin,
            kind=kind,
            applied_as=applied_as,
            late=late,
            lines=tuple(line for _, line, _ in applied),
            balance_after_cents=customer.balance_cents - payment.amount_cents,
            transaction_id=payment.transaction_id,
            charge_id=charge.id,
            charged_by=charge.created_by if counter else None,
            charged_by_label=charge.created_by_label if counter else None,
            demo=payment.demo,
        )
        settlement = Settlement(
            charge=charge,
            applications=tuple(application for application, _, _ in applied),
            customer_name=customer.name,
            paid_at=paid_at,
            receipt=receipt,
            balance_before=customer.balance_cents,
            settles_charge=from_reserved,
            moves_oldest=moves_oldest,
            oldest_open_after=oldest_after,
        )
        return StoredPayment(self._store_id, payment, settlement=settlement)

    def _locate(self, payment: PaymentNotification) -> Charge | None:
        """El cobro se confirma siempre contra la referencia de pey (índice 2).

        La metadata sola no basta: si trae un `chargeId` que no coincide con el
        cobro de esa referencia, el pago no corresponde a ningún cobro.
        """
        charge = None
        if payment.pey_reference:
            charge = self._ledger.find_charge_by_reference(payment.pey_reference)
        if charge is None and payment.channel is Channel.PUSH and payment.charge_id:
            # Pendiente de la prueba real: no está confirmado que el transactionId
            # que devuelve POST /codi/pn sea el del aviso. Si no lo es, la
            # solicitud al celular se localiza por la metadata y su canal.
            candidate = self._ledger.get_charge(payment.charge_id)
            if candidate and candidate.channel is Channel.PUSH:
                charge = candidate
        if charge and payment.charge_id and payment.charge_id != charge.id:
            return None
        return charge

    def _apply(
        self, allocation: Allocation, paid_at: int, *, from_reserved: bool
    ) -> tuple[NoteApplication, ReceiptLine, Debt]:
        """Lo que el pago aplica a una nota, sobre la nota como está ahora.

        Un cobro pendiente siempre tiene apartado lo que asigna, y un pago
        tardío se reparte sobre lo disponible. Si la nota ya no lo tiene,
        cambió mientras se leía: se vuelve a leer y a decidir.
        """
        debt = self._ledger.get_debt(allocation.debt_id)
        if debt is None:
            raise SettlementConflict()
        try:
            held = debt if from_reserved else debt.reserve(allocation.cents)
            after = held.pay(allocation.cents, paid_at)
        except Conflict:
            raise SettlementConflict() from None
        application = NoteApplication(
            debt_id=debt.id,
            cents=allocation.cents,
            paid_before=debt.paid_cents,
            completes=not after.counts_in_balance,
            from_reserved=from_reserved,
        )
        return application, ReceiptLine(debt.id, debt.concept, allocation.cents), debt
