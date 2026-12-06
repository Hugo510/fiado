"""Registro de pagos de pey. Es el único camino por el que un pago entra al sistema.

El webhook y la conciliación terminan aquí, de modo que un mismo pago tiene el
mismo efecto sin importar por dónde llegó ni cuántas veces.
"""

from collections.abc import Callable, Sequence

from fiado.application.ports import (
    Delivery,
    ExceptionNote,
    ExceptionReason,
    InboxResult,
    PaymentInbox,
    PaymentSource,
    StoredPayment,
)
from fiado.domain.payments import PaymentNotification


class RecordPeyPayments:
    def __init__(self, *, inbox: PaymentInbox, store_id: str, clock: Callable[[], int]) -> None:
        self._inbox = inbox
        self._store_id = store_id
        self._clock = clock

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
        return self._inbox.record(
            delivery=delivery,
            payments=[self._stored(payment) for payment in reversed(unique.values())],
            source=source,
            received_at=self._clock(),
            store_id=self._store_id,
        )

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

    def _stored(self, payment: PaymentNotification) -> StoredPayment:
        # Una instalación atiende un solo negocio. La llave del pago es siempre
        # la del negocio configurado: así el mismo transactionId cae en el mismo
        # registro llegue con metadata, sin ella o con una metadata ajena.
        exception = None
        if payment.store_id is not None and payment.store_id != self._store_id:
            exception = ExceptionNote(
                ExceptionReason.STORE_MISMATCH,
                f"La metadata trae storeId {payment.store_id!r} "
                f"y la instalación es {self._store_id!r}",
            )
        return StoredPayment(self._store_id, payment, exception)
