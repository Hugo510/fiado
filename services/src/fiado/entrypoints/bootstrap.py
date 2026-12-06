"""Raíz de composición: decide qué adaptadores usan los handlers.

Los handlers no saben si corren en AWS o en local; piden aquí sus casos de uso.
El modo de pagos se elige con `FIADO_PAYMENTS_MODE`:

- `aws` (por defecto): pey real, secretos en AWS Secrets Manager.
- `pey`: pey real desde local, secretos en variables de entorno (`.env.local`).
- `simulator`: simulador de pey, sin red ni dinero.

Los dos modos locales se niegan a arrancar dentro de Lambda. DynamoDB se
redirige a DynamoDB Local con la variable estándar `AWS_ENDPOINT_URL_DYNAMODB`,
que boto3 lee por su cuenta.
"""

import os
import time
from collections.abc import Callable
from enum import StrEnum
from functools import cache
from pathlib import Path

from fiado.application.ports import PeyGateway
from fiado.application.receive_pey_webhook import ReceivePeyWebhook
from fiado.application.record_payments import RecordPeyPayments
from fiado.application.verify_payment import VerifyPeyPayment

PAYMENTS_MODE_VARIABLE = "FIADO_PAYMENTS_MODE"


class PaymentsMode(StrEnum):
    AWS = "aws"
    PEY = "pey"
    SIMULATOR = "simulator"


class UnsafeConfiguration(RuntimeError):
    """Se pidió un adaptador de desarrollo en un entorno que no es local."""


def running_in_lambda() -> bool:
    return bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))


def payments_mode() -> PaymentsMode:
    raw = os.environ.get(PAYMENTS_MODE_VARIABLE, PaymentsMode.AWS.value).strip().lower()
    try:
        mode = PaymentsMode(raw)
    except ValueError:
        valid = ", ".join(m.value for m in PaymentsMode)
        raise UnsafeConfiguration(
            f"{PAYMENTS_MODE_VARIABLE}={raw!r} no es válido ({valid})"
        ) from None
    if mode is not PaymentsMode.AWS and running_in_lambda():
        raise UnsafeConfiguration(
            f"{PAYMENTS_MODE_VARIABLE}={mode.value} es solo para desarrollo local "
            "y no puede usarse dentro de Lambda"
        )
    return mode


def _secret(aws_id_variable: str, local_variable: str) -> Callable[[], str]:
    """Secreto desde Secrets Manager en AWS o desde el entorno en local."""
    if payments_mode() is PaymentsMode.AWS:
        from fiado.infrastructure.secrets import SecretsManagerSecret

        return SecretsManagerSecret(os.environ[aws_id_variable])
    from fiado.infrastructure.env_secrets import EnvSecret

    return EnvSecret(local_variable)


def webhook_secret() -> Callable[[], str]:
    return _secret("WEBHOOK_SECRET_ID", "PEY_WEBHOOK_SECRET")


def bank_account_id() -> Callable[[], str | None]:
    if payments_mode() is PaymentsMode.SIMULATOR:
        return lambda: None  # el simulador no tiene cuentas
    return _secret("PEY_BANK_ACCOUNT_SECRET_ID", "PEY_BANK_ACCOUNT_ID")


def _clock() -> int:
    return int(time.time())


@cache
def pey_gateway() -> PeyGateway:
    if payments_mode() is PaymentsMode.SIMULATOR:
        from fiado.infrastructure.pey_simulator import SimulatedPeyGateway

        return SimulatedPeyGateway(state_path=Path(os.environ["PEY_SIMULATOR_STATE"]), clock=_clock)
    from fiado.infrastructure.pey_client import PeyClient

    return PeyClient(api_key=_secret("PEY_API_KEY_SECRET_ID", "PEY_API_KEY"))


@cache
def payment_recorder() -> RecordPeyPayments:
    import boto3

    from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox

    return RecordPeyPayments(
        inbox=DynamoDbPaymentInbox(
            client=boto3.client("dynamodb"), table_name=os.environ["TABLE_NAME"]
        ),
        store_id=os.environ["STORE_ID"],
        clock=_clock,
    )


@cache
def receive_pey_webhook() -> ReceivePeyWebhook:
    # La firma se verifica siempre, también en local y con el simulador.
    from fiado.infrastructure.webhook_verifier import (
        SECRET_FORMAT_VARIABLE,
        StandardWebhooksVerifier,
        parse_secret_format,
    )

    secret_format = parse_secret_format(os.environ.get(SECRET_FORMAT_VARIABLE))
    return ReceivePeyWebhook(
        verifier=StandardWebhooksVerifier(webhook_secret(), secret_format),
        recorder=payment_recorder(),
    )


@cache
def verify_pey_payment() -> VerifyPeyPayment:
    return VerifyPeyPayment(pey=pey_gateway(), recorder=payment_recorder(), sleep=time.sleep)


def reset() -> None:
    """Olvida los adaptadores construidos. Para pruebas que cambian el entorno."""
    for factory in (pey_gateway, payment_recorder, receive_pey_webhook, verify_pey_payment):
        factory.cache_clear()
