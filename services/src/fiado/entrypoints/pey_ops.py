"""Lambda de operación manual contra pey. No tiene ruta HTTP.

Existe para probar el hito 1 de punta a punta antes de que lleguen los cobros
del hito 2, que la sustituyen por POST /api/charges y la acción "verificar
pago". Se invoca con `aws lambda invoke`. Cada `create_qr` crea un cobro real.

    {"action": "create_qr", "amountCents": 1}
    {"action": "verify", "channel": "QR", "reference": "<id del QR>"}
"""

import os
import time
import uuid
from typing import Any

import boto3
from aws_lambda_powertools import Logger

from fiado.application.ports import ChargeMetadata
from fiado.application.record_payments import RecordPeyPayments
from fiado.application.verify_payment import VerifyPeyPayment
from fiado.domain.payments import Channel
from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox
from fiado.infrastructure.pey_client import MIN_EXPIRATION_SECONDS, PeyClient, PeyError
from fiado.infrastructure.secrets import SecretsManagerSecret

logger = Logger(service="fiado-pey-ops")

MAX_AMOUNT_CENTS = 1000


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    client = PeyClient(api_key=SecretsManagerSecret(os.environ["PEY_API_KEY_SECRET_ID"]))
    try:
        action = event.get("action")
        if action == "create_qr":
            return _create_qr(client, event)
        if action == "verify":
            return _verify(client, event)
        raise ValueError("action debe ser create_qr o verify")
    except PeyError as error:
        logger.error(
            "pey_error",
            extra={
                "status": error.status,
                "type": error.error_type,
                "request_id": error.request_id,
            },
        )
        raise


def _create_qr(client: PeyClient, event: dict[str, Any]) -> dict[str, Any]:
    amount_cents = event.get("amountCents", 1)
    if type(amount_cents) is not int or not 0 < amount_cents <= MAX_AMOUNT_CENTS:
        raise ValueError(f"amountCents debe ser un entero entre 1 y {MAX_AMOUNT_CENTS}")

    charge_id = f"prueba-{uuid.uuid4().hex[:12]}"
    bank_account_id = SecretsManagerSecret(os.environ["PEY_BANK_ACCOUNT_SECRET_ID"])()
    qr = client.create_qr(
        amount_cents=amount_cents,
        concept="Prueba Fiado",
        expiration_seconds=MIN_EXPIRATION_SECONDS,
        metadata=ChargeMetadata(store_id=os.environ["STORE_ID"], charge_id=charge_id),
        bank_account_id=bank_account_id,
        generate_image=bool(event.get("generateImage", True)),
    )
    logger.info("qr_created", extra={"charge_id": charge_id, "pey_qr_id": qr.id})
    return {
        "chargeId": charge_id,
        "peyQrId": qr.id,
        "amountCents": amount_cents,
        "createdAt": int(time.time()),
        "qrString": qr.qr_string,
        "qrImage": qr.qr_image,
    }


def _verify(client: PeyClient, event: dict[str, Any]) -> dict[str, Any]:
    use_case = VerifyPeyPayment(
        pey=client,
        recorder=RecordPeyPayments(
            inbox=DynamoDbPaymentInbox(
                client=boto3.client("dynamodb"), table_name=os.environ["TABLE_NAME"]
            ),
            default_store_id=os.environ["STORE_ID"],
            clock=lambda: int(time.time()),
        ),
        sleep=time.sleep,
    )
    result = use_case.execute(
        channel=Channel(str(event.get("channel", "QR")).upper()),
        reference=str(event["reference"]),
    )
    logger.info(
        "payment_verified",
        extra={
            "recorded": list(result.inbox.recorded),
            "duplicates": list(result.inbox.duplicates),
        },
    )
    return {
        "paidTransactions": result.paid_transactions,
        "recorded": list(result.inbox.recorded),
        "alreadyRecorded": list(result.inbox.duplicates),
        "truncated": result.truncated,
    }
