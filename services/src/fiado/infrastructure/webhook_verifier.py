"""Verificación de firma con la librería oficial de Standard Webhooks."""

import base64
import binascii
from collections.abc import Callable, Mapping

from standardwebhooks.webhooks import Webhook, WebhookVerificationError

from fiado.application.ports import InvalidSignature
from fiado.infrastructure.secrets import SecretNotConfigured

_PREFIX = "whsec_"


class StandardWebhooksVerifier:
    def __init__(self, secret: Callable[[], str]) -> None:
        self._secret = secret

    def verify(self, body: bytes, headers: Mapping[str, str]) -> None:
        webhook = _build(self._secret())
        try:
            # Se pasan los bytes tal como llegaron; json_parse=False evita reinterpretarlos.
            webhook.verify(body, dict(headers), json_parse=False)
        except WebhookVerificationError as error:
            raise InvalidSignature(str(error)) from error


def _build(secret: str) -> Webhook:
    """Construye el verificador a partir del secreto que entrega pey.

    El estándar usa `whsec_` seguido de la llave en base64, y así lo muestra el
    ejemplo de pey, pero pey no documenta el formato. Regla, en orden:

    1. Con prefijo `whsec_`, o si todo el valor es base64 estricto, lo
       interpreta la librería, como marca el estándar.
    2. En cualquier otro caso se usa el texto como bytes crudos.
    """
    secret = secret.strip()
    if not secret:
        raise SecretNotConfigured("El secreto del webhook está vacío")
    if secret.startswith(_PREFIX) or _is_strict_base64(secret):
        return Webhook(secret)
    return Webhook(secret.encode("utf-8"))


def _is_strict_base64(value: str) -> bool:
    try:
        base64.b64decode(value + "=" * (-len(value) % 4), validate=True)
    except (binascii.Error, ValueError):
        return False
    return True
