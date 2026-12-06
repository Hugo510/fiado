"""Verificación de firma con la librería oficial de Standard Webhooks."""

import base64
import binascii
from collections.abc import Callable, Mapping
from enum import StrEnum

from standardwebhooks.webhooks import Webhook, WebhookVerificationError

from fiado.application.ports import InvalidSignature
from fiado.infrastructure.secrets import SecretNotConfigured

_PREFIX = "whsec_"
SECRET_FORMAT_VARIABLE = "PEY_WEBHOOK_SECRET_FORMAT"


class SecretFormat(StrEnum):
    """Cómo leer un secreto que no trae el prefijo `whsec_`."""

    BASE64 = "base64"
    """El valor es la llave en base64, como marca Standard Webhooks."""
    TEXT = "text"
    """El valor se usa tal cual, como bytes UTF-8."""


# pey no documenta el formato. El estándar define la llave en base64, así que
# ese es el valor por defecto; si la primera prueba real falla la firma, se
# cambia la configuración a `text` sin tocar el código.
DEFAULT_SECRET_FORMAT = SecretFormat.BASE64


class WebhookSecretMisconfigured(SecretNotConfigured):
    """El secreto o su formato configurado no sirven para verificar firmas."""


def parse_secret_format(value: str | None) -> SecretFormat:
    if value is None or not value.strip():
        return DEFAULT_SECRET_FORMAT
    try:
        return SecretFormat(value.strip().lower())
    except ValueError:
        valid = ", ".join(item.value for item in SecretFormat)
        raise WebhookSecretMisconfigured(
            f"{SECRET_FORMAT_VARIABLE}={value!r} no es válido ({valid})"
        ) from None


def build_webhook(secret: str, secret_format: SecretFormat = DEFAULT_SECRET_FORMAT) -> Webhook:
    """Construye el firmador/verificador a partir del secreto que entrega pey.

    - Con prefijo `whsec_` lo interpreta la librería, sin importar el formato.
    - Sin prefijo decide `secret_format`, que viene de la configuración. No se
      adivina el formato a partir del contenido.

    Los mensajes de error nunca incluyen el secreto.
    """
    secret = secret.strip()
    if not secret:
        raise WebhookSecretMisconfigured("El secreto del webhook está vacío")
    if secret.startswith(_PREFIX):
        encoded = secret[len(_PREFIX) :]
    elif secret_format is SecretFormat.TEXT:
        return Webhook(secret.encode("utf-8"))
    else:
        encoded = secret
    try:
        key = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        key = b""
    if not key:
        raise WebhookSecretMisconfigured(
            "El secreto del webhook no es base64 válido. Si pey lo entrega como "
            f"texto simple, configura {SECRET_FORMAT_VARIABLE}={SecretFormat.TEXT.value}"
        )
    return Webhook(key)


class StandardWebhooksVerifier:
    def __init__(
        self,
        secret: Callable[[], str],
        secret_format: SecretFormat = DEFAULT_SECRET_FORMAT,
    ) -> None:
        self._secret = secret
        self._format = secret_format

    def verify(self, body: bytes, headers: Mapping[str, str]) -> None:
        secret = self._secret()
        webhook = build_webhook(secret, self._format)
        try:
            # Se pasan los bytes tal como llegaron; json_parse=False evita reinterpretarlos.
            webhook.verify(body, dict(headers), json_parse=False)
        except WebhookVerificationError as error:
            # Motivo de la librería (encabezados, antigüedad o firma) y cómo se
            # leyó el secreto, para diagnosticar sin exponerlo.
            reading = "whsec_" if secret.strip().startswith(_PREFIX) else self._format.value
            raise InvalidSignature(f"{error} (secreto leído como {reading})") from error
