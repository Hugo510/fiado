"""Clientes del negocio: solo nombre y celular, con consentimiento registrado."""

from dataclasses import dataclass

from fiado.domain.errors import Conflict, ValidationError
from fiado.domain.payday import Payday

MAX_NAME_LENGTH = 60
MAX_CREDIT_LIMIT_CENTS = 10_000_000
"""Tope del límite de crédito ($100,000.00): más alto es un error de dedo."""
NEAR_LIMIT_PERCENT = 80
"""Arriba de este porcentaje del límite, la tienda ve un aviso."""
PHONE_DIGITS = 10


@dataclass(frozen=True, slots=True)
class Customer:
    id: str
    name: str
    phone: str
    """Celular de 10 dígitos. Nunca se escribe en registros."""
    consent_at: int
    created_at: int
    balance_cents: int = 0
    """Suma de lo que falta de sus notas. Cambia en la misma transacción que ellas."""
    reserved_cents: int = 0
    """Suma de lo apartado por sus cobros pendientes."""
    disputed_cents: int = 0
    """Suma de lo que falta de sus notas en duda. Sigue contando en su saldo."""
    disputed_count: int = 0
    """Cuántas de sus notas están en duda."""
    oldest_open_debt_at: int | None = None
    """Cuándo se anotó su nota abierta más vieja. Sin notas abiertas, no hay fecha.
    Cambia en las mismas transacciones que anotan, saldan, cancelan o perdonan."""
    last_paid_at: int | None = None
    """Cuándo se registró su último pago."""
    link_version: int = 1
    """Versión de su enlace de Mi cuenta. Subirla anula los enlaces anteriores."""
    link_enabled: bool = True
    link_shared_at: int | None = None
    """Última vez que la tienda pidió el enlace para compartirlo."""
    link_last_seen_day: str | None = None
    """Último día (ISO, zona del negocio) en que el enlace se abrió."""
    customer_charge_id: str | None = None
    """El cobro pendiente que el cliente creó desde Mi cuenta. Solo puede tener uno:
    se fija al apartar y se quita al saldar, vencer o cancelar ese cobro."""
    payday: Payday | None = None
    """Su día de pago, si tiene uno."""
    payday_set_by: str | None = None
    """Quién lo fijó: el usuario de la tienda o `customer:<id>`."""
    payday_set_at: int | None = None
    next_due_date: str | None = None
    """Su siguiente fecha de pago (ISO, zona del negocio). Ordena el índice del día de pago."""
    auto_push: bool = False
    """Cobro automático a su celular en su día de pago. Solo con consentimiento."""
    auto_push_consent_at: int | None = None
    auto_push_consent_by: str | None = None
    """Quién registró el consentimiento: `customer:<id>` o el usuario que lo confirmó."""
    credit_limit_cents: int | None = None
    """Hasta cuánto se le fía. Sin valor, no tiene límite. Solo lo fija la dueña."""

    @property
    def credit_available_cents(self) -> int | None:
        """Cuánto más se le puede fiar. Sin límite, no hay tope."""
        if self.credit_limit_cents is None:
            return None
        return max(0, self.credit_limit_cents - self.balance_cents)

    @property
    def near_credit_limit(self) -> bool:
        """Su saldo va arriba del 80 % de su límite."""
        limit = self.credit_limit_cents
        return limit is not None and self.balance_cents * 100 > limit * NEAR_LIMIT_PERCENT

    @property
    def owes(self) -> bool:
        return self.balance_cents > 0

    @property
    def available_cents(self) -> int:
        """Lo que se le puede cobrar ahora: lo que debe, menos lo apartado y lo que está en duda."""
        return self.balance_cents - self.reserved_cents - self.disputed_cents

    @property
    def first_name(self) -> str:
        return self.name.split(" ")[0]

    @property
    def masked_phone(self) -> str:
        return f"••• ••• {self.phone[-4:]}"


def new_customer(
    *, customer_id: str, name: object, phone: object, consent: object, now: int
) -> Customer:
    if not isinstance(name, str) or not name.strip():
        raise ValidationError("Escribe el nombre del cliente.", "INVALID_NAME")
    clean_name = " ".join(name.split())
    if len(clean_name) > MAX_NAME_LENGTH:
        raise ValidationError(
            f"El nombre admite hasta {MAX_NAME_LENGTH} caracteres.", "INVALID_NAME"
        )
    if consent is not True:
        raise ValidationError(
            "El cliente debe aceptar que guardemos su nombre y celular.", "CONSENT_REQUIRED"
        )
    return Customer(
        id=customer_id,
        name=clean_name,
        phone=normalize_phone(phone),
        consent_at=now,
        created_at=now,
    )


SEED_PHONE_PREFIX = "55000001"
"""Los celulares ficticios de la siembra: 55 0000 0100 a 0199. No son de nadie."""


def is_seed_phone(phone: str) -> bool:
    """Un celular del rango de la siembra: ahí nunca sale una solicitud de cobro."""
    return phone.startswith(SEED_PHONE_PREFIX)


class ExamplePhonePush(Conflict):
    """Candado: a un cliente de ejemplo no se le manda ninguna solicitud al celular."""

    code = "EXAMPLE_PHONE"

    def __init__(self) -> None:
        super().__init__(
            "Es un cliente de ejemplo con número ficticio. Para probar el cobro al "
            "celular, agrégate como cliente con tu propio número."
        )


def normalize_phone(phone: object) -> str:
    """Deja el celular en 10 dígitos. Acepta espacios, guiones y el prefijo +52."""
    if not isinstance(phone, str):
        raise ValidationError("El celular debe tener 10 dígitos.", "INVALID_PHONE")
    digits = "".join(character for character in phone if character.isdigit())
    if phone.strip().startswith("+52") and len(digits) == PHONE_DIGITS + 2:
        digits = digits[2:]
    if len(digits) != PHONE_DIGITS or any(c not in " -()+0123456789" for c in phone.strip()):
        raise ValidationError("El celular debe tener 10 dígitos.", "INVALID_PHONE")
    return digits


def require_credit_limit(limit: object) -> int | None:
    """El límite que mandó la dueña: centavos enteros positivos, o `None` para quitarlo."""
    if limit is None:
        return None
    valid = isinstance(limit, int) and not isinstance(limit, bool)
    if not valid or not 100 <= limit <= MAX_CREDIT_LIMIT_CENTS:  # type: ignore[operator]
        raise ValidationError(
            "El límite va de $1.00 a $100,000.00, o déjalo vacío para quitarlo.",
            "INVALID_CREDIT_LIMIT",
        )
    return limit  # type: ignore[return-value]
