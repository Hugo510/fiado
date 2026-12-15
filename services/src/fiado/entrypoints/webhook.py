"""Lambda de webhook: POST /webhooks/pey.

Responde rápido: una lectura de secreto en caché y una escritura en DynamoDB.
No llama a pey ni registra el cuerpo recibido, solo identificadores.
"""

import base64
import json
from typing import Any

from aws_lambda_powertools import Logger

from fiado.application.receive_pey_webhook import WebhookResult, WebhookStatus
from fiado.application.telemetry import WEBHOOK_SERVER_ERROR
from fiado.domain.payments import InvalidPaymentNotification, payments_from_webhook_event
from fiado.entrypoints import bootstrap, tenancy
from fiado.infrastructure.secrets import SecretNotConfigured

logger = Logger(service="fiado-webhook")

MAX_BODY_BYTES = 64 * 1024

_HTTP_STATUS = {
    WebhookStatus.RECORDED: 200,
    WebhookStatus.DUPLICATE: 200,
    WebhookStatus.IGNORED: 200,
    WebhookStatus.INVALID_SIGNATURE: 401,
    # Firmado pero ilegible: reintentar no lo arregla. Queda como excepción.
    WebhookStatus.MALFORMED: 200,
}
_WARNINGS = {WebhookStatus.INVALID_SIGNATURE, WebhookStatus.MALFORMED}


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    with tenancy.use_store(_announced_store(event)):
        return handle(event, bootstrap.receive_pey_webhook)


def _announced_store(event: dict[str, Any]) -> str | None:
    """El negocio que dice la metadata del aviso, si es uno dado de alta aquí.

    Se lee antes de comprobar la firma solo para saber a qué negocio entregar el
    aviso; el caso de uso comprueba la firma antes de escribir nada. Si la
    metadata no trae negocio, trae uno que no existe o trae varios, lo atiende
    el negocio de la instalación y el pago queda en «Por revisar», como siempre.
    """
    if not tenancy.self_service_enabled():
        return None
    try:
        payments = payments_from_webhook_event(json.loads(_raw_body(event)))
    except (ValueError, TypeError, AttributeError, InvalidPaymentNotification):
        return None
    announced = {payment.store_id for payment in payments}
    return bootstrap.known_store_id(next(iter(announced))) if len(announced) == 1 else None


def handle(event: dict[str, Any], use_case_factory: Any) -> dict[str, Any]:
    try:
        body = _raw_body(event)
    except ValueError:
        return _response(400, "INVALID_BODY")
    if len(body) > MAX_BODY_BYTES:
        return _response(413, "BODY_TOO_LARGE")

    try:
        result: WebhookResult = use_case_factory().execute(
            body=body, headers=event.get("headers") or {}
        )
    except SecretNotConfigured as error:
        # Desplegado pero sin secreto cargado o con formato mal configurado:
        # pey debe reintentar más tarde. El mensaje no contiene el secreto.
        logger.error("webhook_secret_not_configured", extra={"detail": str(error)})
        bootstrap.telemetry().count(WEBHOOK_SERVER_ERROR)
        return _response(503, "NOT_READY")

    if result.status is WebhookStatus.INVALID_SIGNATURE:
        logger.warning(
            "pey_webhook_invalid_signature",
            extra={
                "detail": result.detail,
                "webhook_id": _header(event, "webhook-id"),
                "hint": (
                    "Si la URL y el secreto son los del portal de pey, revisa "
                    "PEY_WEBHOOK_SECRET_FORMAT (base64 o text) y el reloj del emisor."
                ),
            },
        )
        return _response(401, result.status.value)

    log = logger.warning if result.status in _WARNINGS else logger.info
    log(
        "pey_webhook",
        extra={
            "status": result.status.value,
            "webhook_id": result.delivery_id,
            "event_type": result.event_type,
            "recorded": list(result.recorded),
            "duplicates": list(result.duplicates),
            "detail": result.detail,
        },
    )
    return _response(_HTTP_STATUS[result.status], result.status.value)


def _header(event: dict[str, Any], name: str) -> str | None:
    for key, value in (event.get("headers") or {}).items():
        if key.lower() == name:
            return str(value)[:128]
    return None


def _raw_body(event: dict[str, Any]) -> bytes:
    body = event.get("body") or ""
    if event.get("isBase64Encoded"):
        return base64.b64decode(body, validate=True)
    return body.encode("utf-8")


def _response(status: int, code: str) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json"},
        "body": json.dumps({"status": code}),
    }
