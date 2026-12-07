"""Lambda de operación manual contra pey. No tiene ruta HTTP.

Existe para la primera prueba real con pey: crea un QR suelto y lo concilia sin
pasar por clientes ni deudas. La aplicación usa POST /api/charges y
POST /api/charges/{id}/verify. Se invoca con `aws lambda invoke`. Cada
`create_qr` crea un cobro real, y su pago queda con una excepción
NO_ACTIVE_CHARGE porque no pertenece a ningún cobro del fiado.

    {"action": "create_qr", "amountCents": 1}
    {"action": "verify", "channel": "QR", "reference": "<id del QR>"}
"""

import os
import time
import uuid
from typing import Any

from aws_lambda_powertools import Logger

from fiado.application.ports import ChargeMetadata
from fiado.domain.payments import Channel
from fiado.entrypoints import bootstrap
from fiado.infrastructure.pey_client import MIN_EXPIRATION_SECONDS, PeyError

logger = Logger(service="fiado-pey-ops")

MAX_AMOUNT_CENTS = 1000


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    try:
        action = event.get("action")
        if action == "create_qr":
            return _create_qr(event)
        if action == "verify":
            return _verify(event)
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


def _create_qr(event: dict[str, Any]) -> dict[str, Any]:
    amount_cents = event.get("amountCents", 1)
    if type(amount_cents) is not int or not 0 < amount_cents <= MAX_AMOUNT_CENTS:
        raise ValueError(f"amountCents debe ser un entero entre 1 y {MAX_AMOUNT_CENTS}")

    charge_id = f"prueba-{uuid.uuid4().hex[:12]}"
    qr = bootstrap.pey_gateway().create_qr(
        amount_cents=amount_cents,
        concept="Prueba Fiado",
        expiration_seconds=MIN_EXPIRATION_SECONDS,
        metadata=ChargeMetadata(store_id=os.environ["STORE_ID"], charge_id=charge_id),
        bank_account_id=bootstrap.bank_account_id()(),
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


def _verify(event: dict[str, Any]) -> dict[str, Any]:
    result = bootstrap.verify_pey_payment().execute(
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
