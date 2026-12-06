"""Caso de uso: recibir un aviso de pey, verificarlo y guardarlo una sola vez."""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum

from fiado.application.ports import Delivery, InvalidSignature, PaymentSource, SignatureVerifier
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.payments import InvalidPaymentNotification, payments_from_webhook_event

WEBHOOK_ID_HEADER = "webhook-id"
UNKNOWN_EVENT_TYPE = "unknown"


class WebhookStatus(StrEnum):
    RECORDED = "RECORDED"
    """Al menos un pago nuevo quedó guardado."""
    DUPLICATE = "DUPLICATE"
    """Misma entrega, o todos sus pagos ya existían. Sin efecto."""
    IGNORED = "IGNORED"
    """Evento firmado sin pagos que procesar. Solo se registra la entrega."""
    INVALID_SIGNATURE = "INVALID_SIGNATURE"
    """Firma inválida. No se guarda nada."""
    MALFORMED = "MALFORMED"
    """Firma válida pero el contenido no se entiende. Se guarda la entrega y se
    abre una excepción; se responde 200 porque reintentar no lo arreglaría."""


@dataclass(frozen=True, slots=True)
class WebhookResult:
    status: WebhookStatus
    delivery_id: str | None = None
    event_type: str | None = None
    recorded: tuple[str, ...] = ()
    duplicates: tuple[str, ...] = ()
    detail: str | None = None


class ReceivePeyWebhook:
    def __init__(self, *, verifier: SignatureVerifier, recorder: RecordPeyPayments) -> None:
        self._verifier = verifier
        self._recorder = recorder

    def execute(self, *, body: bytes, headers: Mapping[str, str]) -> WebhookResult:
        headers = {name.lower(): value for name, value in headers.items()}

        # 1. La firma se verifica sobre el cuerpo tal como llegó, antes de leerlo.
        try:
            self._verifier.verify(body, headers)
        except InvalidSignature as error:
            return WebhookResult(WebhookStatus.INVALID_SIGNATURE, detail=str(error))

        delivery_id = headers[WEBHOOK_ID_HEADER]

        try:
            event = json.loads(body)
        except ValueError:
            return self._malformed(delivery_id, None, "JSON inválido")
        if not isinstance(event, dict) or not isinstance(event.get("type"), str):
            return self._malformed(delivery_id, None, "Falta type")
        event_type: str = event["type"]

        # 2. Los tipos que no traen pagos, conocidos o no, devuelven lista vacía.
        try:
            payments = payments_from_webhook_event(event)
        except InvalidPaymentNotification as error:
            return self._malformed(delivery_id, event_type, str(error))

        # 3. Entrega y pagos se escriben juntos: si algo falla, pey reintenta y
        #    no queda una entrega marcada como vista sin sus pagos.
        result = self._recorder.execute(
            payments,
            source=PaymentSource.WEBHOOK,
            delivery=Delivery(delivery_id, event_type),
        )

        if result.duplicate_delivery:
            status = WebhookStatus.DUPLICATE
        elif result.recorded:
            status = WebhookStatus.RECORDED
        elif result.duplicates:
            status = WebhookStatus.DUPLICATE
        else:
            status = WebhookStatus.IGNORED
        return WebhookResult(status, delivery_id, event_type, result.recorded, result.duplicates)

    def _malformed(self, delivery_id: str, event_type: str | None, detail: str) -> WebhookResult:
        result = self._recorder.record_malformed(
            Delivery(delivery_id, event_type or UNKNOWN_EVENT_TYPE), detail
        )
        status = WebhookStatus.DUPLICATE if result.duplicate_delivery else WebhookStatus.MALFORMED
        return WebhookResult(status, delivery_id, event_type, detail=detail)
