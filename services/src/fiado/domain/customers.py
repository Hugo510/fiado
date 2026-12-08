"""Clientes del negocio: solo nombre y celular, con consentimiento registrado."""

from dataclasses import dataclass

from fiado.domain.errors import ValidationError
from fiado.domain.payday import Payday

MAX_NAME_LENGTH = 60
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
