"""Caso de uso: conciliación de respaldo ("verificar pago").

Pregunta a pey por los pagos de un cobro y los registra por el mismo camino que
el webhook. Sirve cuando el aviso no llegó o se quiere confirmar un cobro.
"""

from collections.abc import Callable
from dataclasses import dataclass

from fiado.application.ports import InboxResult, PaymentSource, PeyGateway
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.payments import Channel, PaymentNotification, payment_from_transaction

# Un QR vigente unos minutos no acumula páginas de pagos: el tope evita
# consultas largas si algo anda mal.
MAX_QR_PAGES = 3
PAUSE_BETWEEN_PAGES_SECONDS = 0.5


@dataclass(frozen=True, slots=True)
class VerificationResult:
    paid_transactions: int
    """Pagos liquidados que pey reporta para la referencia."""
    inbox: InboxResult
    truncated: bool = False
    """Quedaron páginas sin leer por el tope de consultas."""


class VerifyPeyPayment:
    def __init__(
        self,
        *,
        pey: PeyGateway,
        recorder: RecordPeyPayments,
        sleep: Callable[[float], None],
    ) -> None:
        self._pey = pey
        self._recorder = recorder
        self._sleep = sleep

    def execute(self, *, channel: Channel, reference: str) -> VerificationResult:
        truncated = False
        if channel is Channel.QR:
            payments, truncated = self._qr_payments(reference)
        elif channel is Channel.PUSH:
            payment = payment_from_transaction(
                self._pey.get_transaction(reference), channel=Channel.PUSH
            )
            payments = [payment] if payment else []
        else:
            link = self._pey.get_payment_link(reference)
            payments = [
                payment
                for transaction in link.transactions
                if (
                    payment := payment_from_transaction(
                        transaction,
                        channel=Channel.LINK,
                        reference=link.id,
                        client_reference_id=link.client_reference_id,
                    )
                )
            ]
        result = self._recorder.execute(payments, source=PaymentSource.RECONCILIATION)
        return VerificationResult(len(payments), result, truncated)

    def _qr_payments(self, qr_id: str) -> tuple[list[PaymentNotification], bool]:
        payments: list[PaymentNotification] = []
        next_token: str | None = None
        for page_number in range(MAX_QR_PAGES):
            if page_number:
                self._sleep(PAUSE_BETWEEN_PAGES_SECONDS)  # nunca en ráfaga
            page = self._pey.list_qr_transactions(qr_id, next_token=next_token)
            for transaction in page.items:
                payment = payment_from_transaction(transaction, channel=Channel.QR, reference=qr_id)
                if payment:
                    payments.append(payment)
            next_token = page.next_token
            if not next_token:
                return payments, False
        return payments, True
