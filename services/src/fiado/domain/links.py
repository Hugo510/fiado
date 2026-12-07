"""Enlaces firmados: el de Mi cuenta y el de un comprobante.

Ningún token se guarda. La firma es HMAC-SHA256 con una llave propia del
negocio, así que el servidor puede volver a calcular el enlace cuantas veces
haga falta, y comprobar uno recibido sin leer la base de datos.

- Cuenta: `<customerId>.<versión>.<firma>` sobre `cuenta|<storeId>|<customerId>|<versión>`.
- Comprobante: `<comprobanteId>.<firma>` sobre `comprobante|<storeId>|<comprobanteId>`.
  No lleva versión: un enlace de comprobante compartido no se puede anular.
"""

import base64
import hashlib
import hmac
import re
from dataclasses import dataclass
from datetime import date

MIN_KEY_BYTES = 32
DEFAULT_LINK_IDLE_DAYS = 180
_MAX_TOKEN_LENGTH = 200
_ID = r"[0-9A-Za-z]{1,64}"
_SIGNATURE = r"[0-9A-Za-z_-]{43}"
_ACCOUNT_TOKEN = re.compile(rf"({_ID})\.([1-9][0-9]{{0,8}})\.({_SIGNATURE})")
_RECEIPT_TOKEN = re.compile(rf"({_ID})\.({_SIGNATURE})")


class WeakLinkKey(ValueError):
    """La llave de firma es demasiado corta para usarse."""


@dataclass(frozen=True, slots=True)
class AccountClaim:
    """Lo que afirma un enlace de cuenta cuya firma ya se comprobó."""

    customer_id: str
    version: int


class LinkSigner:
    """Firma y comprueba enlaces de un negocio. La llave nunca sale de aquí."""

    def __init__(self, *, key: str, store_id: str) -> None:
        raw = key.encode("utf-8")
        if len(raw) < MIN_KEY_BYTES:
            raise WeakLinkKey(f"La llave de enlaces debe tener al menos {MIN_KEY_BYTES} bytes")
        self._key = raw
        self._store_id = store_id

    def account_token(self, customer_id: str, version: int) -> str:
        signature = self._sign(f"cuenta|{self._store_id}|{customer_id}|{version}")
        return f"{customer_id}.{version}.{signature}"

    def receipt_token(self, receipt_id: str) -> str:
        return f"{receipt_id}.{self._sign(f'comprobante|{self._store_id}|{receipt_id}')}"

    def verify_account(self, token: object) -> AccountClaim | None:
        """La firma se compara en tiempo constante. `None` si el enlace no es nuestro."""
        found = _match(_ACCOUNT_TOKEN, token)
        if found is None:
            return None
        customer_id, version, signature = found.groups()
        expected = self._sign(f"cuenta|{self._store_id}|{customer_id}|{version}")
        if not hmac.compare_digest(expected, signature):
            return None
        return AccountClaim(customer_id, int(version))

    def verify_receipt(self, token: object) -> str | None:
        """Devuelve el id del comprobante si la firma es nuestra."""
        found = _match(_RECEIPT_TOKEN, token)
        if found is None:
            return None
        receipt_id, signature = found.groups()
        expected = self._sign(f"comprobante|{self._store_id}|{receipt_id}")
        return receipt_id if hmac.compare_digest(expected, signature) else None

    def _sign(self, message: str) -> str:
        digest = hmac.new(self._key, message.encode("utf-8"), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _match(pattern: re.Pattern[str], token: object) -> re.Match[str] | None:
    if not isinstance(token, str) or len(token) > _MAX_TOKEN_LENGTH:
        return None
    return pattern.fullmatch(token)


def link_last_activity(created_day: date, shared_day: date | None, seen_day: date | None) -> date:
    """Lo más reciente entre el alta, la última vez que se compartió y la última apertura."""
    return max(day for day in (created_day, shared_day, seen_day) if day is not None)


def link_idle_expired(last_activity: date, today: date, idle_days: int) -> bool:
    """Caduca por desuso: pasaron más de `idle_days` días sin compartirse ni abrirse."""
    return (today - last_activity).days > idle_days
