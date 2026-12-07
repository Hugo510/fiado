"""Registro de pagos de pey. Es el único camino por el que un pago entra al sistema.

El webhook y la conciliación terminan aquí, de modo que un mismo pago tiene el
mismo efecto sin importar por dónde llegó ni cuántas veces. Para cada pago se
localiza su cobro, el dominio decide si lo salda o va a excepciones, y todo se
escribe en una sola transacción.
"""

from collections.abc import Callable, Sequence

from fiado.application.ports import (
    Delivery,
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
from fiado.domain.charges import Allocation, Charge
from fiado.domain.errors import Conflict
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.settlement import Reject, Settle, decide

MAX_ATTEMPTS = 3
"""Vueltas ante un cobro que cambió mientras se escribía (dos pagos a la vez)."""


class RecordPeyPayments:
    def __init__(
        self,
        *,
        inbox: PaymentInbox,
        ledger: Ledger,
        store_id: str,
        clock: Callable[[], int],
        api_key_id: Callable[[], str | None] = lambda: None,
    ) -> None:
        self._inbox = inbox
        self._ledger = ledger
        self._store_id = store_id
        self._clock = clock
        self._api_key_id = api_key_id

    def execute(
        self,
        payments: Sequence[PaymentNotification],
        *,
        source: PaymentSource,
        delivery: Delivery | None = None,
    ) -> InboxResult:
        if delivery is None and not payments:
            return InboxResult()
        # Un mismo transactionId repetido en la entrada cuenta una sola vez.
        unique = {payment.transaction_id: payment for payment in reversed(payments)}
        ordered = list(reversed(unique.values()))
        for attempt in range(MAX_ATTEMPTS):
            now = self._clock()
            try:
                return self._inbox.record(
                    delivery=delivery,
                    payments=self._decide_all(ordered, now),
                    source=source,
                    received_at=now,
                    store_id=self._store_id,
                )
            except SettlementConflict:
                # Otro pago saldó el cobro entre la lectura y la escritura. Se
                # vuelve a leer: ahora este será un segundo pago o un duplicado.
                if attempt == MAX_ATTEMPTS - 1:
                    raise
        raise AssertionError("inalcanzable")  # pragma: no cover

    def record_malformed(self, delivery: Delivery, detail: str) -> InboxResult:
        """Guarda una entrega firmada que no se pudo interpretar y abre su excepción.

        La entrega queda marcada como vista, de modo que un reintento de pey no
        abre la excepción dos veces.
        """
        return self._inbox.record(
            delivery=delivery,
            payments=[],
            source=PaymentSource.WEBHOOK,
            received_at=self._clock(),
            store_id=self._store_id,
            delivery_exception=ExceptionNote(ExceptionReason.MALFORMED_EVENT, detail),
        )

    def _decide_all(self, payments: Sequence[PaymentNotification], now: int) -> list[StoredPayment]:
        stored: list[StoredPayment] = []
        settled_here: set[str] = set()
        for payment in payments:
            charge = self._locate(payment)
            decision = decide(
                payment, charge, store_id=self._store_id, api_key_id=self._api_key_id(), now=now
            )
            if isinstance(decision, Settle) and decision.charge.id in settled_here:
                # Dos pagos del mismo cobro en un mismo aviso: solo el primero salda.
                decision = Reject(
                    ExceptionReason.SECOND_PAYMENT,
                    "El cobro ya estaba pagado con otro pago",
                    decision.charge.id,
                )
            stored.append(self._stored(payment, decision, now))
            if isinstance(decision, Settle):
                settled_here.add(decision.charge.id)
        return stored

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

    def _stored(
        self, payment: PaymentNotification, decision: Settle | Reject, now: int
    ) -> StoredPayment:
        # Una instalación atiende un solo negocio. La llave del pago es siempre
        # la del negocio configurado: así el mismo transactionId cae en el mismo
        # registro llegue con metadata, sin ella o con una metadata ajena.
        if isinstance(decision, Reject):
            note = ExceptionNote(decision.reason, decision.detail, decision.charge_id)
            return StoredPayment(self._store_id, payment, exception=note)
        charge = decision.charge
        paid_at = payment.date_paid_seconds or now
        customer = self._ledger.get_customer(charge.customer_id)
        settlement = Settlement(
            charge=charge,
            applications=tuple(
                self._application(allocation, paid_at) for allocation in charge.allocations
            ),
            customer_name=customer.name if customer else "",
            paid_at=paid_at,
        )
        return StoredPayment(self._store_id, payment, settlement=settlement)

    def _application(self, allocation: Allocation, paid_at: int) -> NoteApplication:
        """Lo que el pago aplica a una nota, sobre la nota como está ahora.

        Un cobro pendiente siempre tiene apartado lo que asigna. Si la nota ya
        no lo tiene, cambió mientras se leía: se vuelve a leer y a decidir.
        """
        debt = self._ledger.get_debt(allocation.debt_id)
        if debt is None:
            raise SettlementConflict()
        try:
            after = debt.pay(allocation.cents, paid_at)
        except Conflict:
            raise SettlementConflict() from None
        return NoteApplication(
            debt_id=debt.id,
            cents=allocation.cents,
            paid_before=debt.paid_cents,
            completes=not after.counts_in_balance,
        )
