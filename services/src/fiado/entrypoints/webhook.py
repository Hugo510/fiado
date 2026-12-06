"""Lambda de webhook: POST /webhooks/pey.

Responde rápido: una lectura de secreto en caché y una escritura en DynamoDB.
No llama a pey ni registra el cuerpo recibido, solo identificadores.
"""

import base64
import json
import os
import time
from functools import cache
from typing import Any

from aws_lambda_powertools import Logger

from fiado.application.receive_pey_webhook import (
    ReceivePeyWebhook,
    WebhookResult,
    WebhookStatus,
)
from fiado.infrastructure.secrets import SecretNotConfigured

logger = Logger(service="fiado-webhook")

MAX_BODY_BYTES = 64 * 1024

_HTTP_STATUS = {
    WebhookStatus.RECORDED: 200,
    WebhookStatus.DUPLICATE: 200,
    WebhookStatus.IGNORED: 200,
    WebhookStatus.INVALID_SIGNATURE: 401,
    WebhookStatus.MALFORMED: 422,
}


@cache
def _use_case() -> ReceivePeyWebhook:
    # Los adaptadores se importan aquí para que las pruebas del handler no
    # necesiten boto3 ni credenciales.
    import boto3

    from fiado.application.record_payments import RecordPeyPayments
    from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox
    from fiado.infrastructure.secrets import SecretsManagerSecret
    from fiado.infrastructure.webhook_verifier import StandardWebhooksVerifier

    return ReceivePeyWebhook(
        verifier=StandardWebhooksVerifier(SecretsManagerSecret(os.environ["WEBHOOK_SECRET_ID"])),
        recorder=RecordPeyPayments(
            inbox=DynamoDbPaymentInbox(
                client=boto3.client("dynamodb"), table_name=os.environ["TABLE_NAME"]
            ),
            default_store_id=os.environ["STORE_ID"],
            clock=lambda: int(time.time()),
        ),
    )


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    return handle(event, _use_case)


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
    except SecretNotConfigured:
        # Desplegado pero sin secreto cargado: pey debe reintentar más tarde.
        logger.error("webhook_secret_not_configured")
        return _response(503, "NOT_READY")

    log = logger.info if _HTTP_STATUS[result.status] == 200 else logger.warning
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
