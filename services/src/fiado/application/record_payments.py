"""Registro de pagos de pey. Es el único camino por el que un pago entra al sistema.

El webhook y la conciliación terminan aquí, de modo que un mismo pago tiene el
mismo efecto sin importar por dónde llegó ni cuántas veces.
"""

from collections.abc import Callable, Sequence

from fiado.application.ports import (
    Delivery,
    InboxResult,
    PaymentInbox,
    PaymentSource,
    StoredPayment,
)
from fiado.domain.payments import PaymentNotification


class RecordPeyPayments:
    def __init__(
        self, *, inbox: PaymentInbox, default_store_id: str, clock: Callable[[], int]
    ) -> None:
        self._inbox = inbox
        self._default_store_id = default_store_id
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
            payments=[
                # Una instalación atiende un solo negocio: si la metadata no
                # viene, el pago es del negocio configurado.
                StoredPayment(payment.store_id or self._default_store_id, payment)
                for payment in reversed(unique.values())
            ],
            source=source,
            received_at=self._clock(),
        )
