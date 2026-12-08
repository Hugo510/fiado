"""Comprobante de un pago confirmado por pey.

Nace en la misma transacción que salda el pago y no existe otra forma de
crearlo. Su folio es lo que una persona puede dictar o teclear para que la
tienda compruebe, en vivo, que el pago existe.
"""

from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum

from fiado.domain.charges import ChargeKind, ChargeOrigin
from fiado.domain.errors import ValidationError
from fiado.domain.payments import Channel

FOLIO_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
"""Sin 0, 1, I, L ni O, que se confunden al leerlos o dictarlos."""
FOLIO_LENGTH = 8


class AppliedAs(StrEnum):
    """Por qué camino llegó el pago a las notas."""

    CHARGE = "CHARGE"
    """Saldó su cobro, con las notas que el cobro tenía apartadas."""
    LATE = "LATE"
    """Pago tardío: su cobro ya había vencido o se canceló. Fue a lo más viejo."""
    ADDITIONAL = "ADDITIONAL"
    """Pago adicional: otro pago de un cobro ya pagado. Fue a lo más viejo."""


@dataclass(frozen=True, slots=True)
class ReceiptLine:
    """Lo que el pago aplicó a una nota."""

    debt_id: str
    concept: str
    cents: int


@dataclass(frozen=True, slots=True)
class Receipt:
    id: str
    folio: str
    customer_id: str
    customer_first_name: str
    """Solo el nombre de pila: el comprobante se comparte."""
    amount_cents: int
    issued_at: int
    """Cuándo se registró el pago. Es el día que cuenta para el corte."""
    paid_at: int
    """Cuándo dice pey que se pagó."""
    channel: Channel
    origin: ChargeOrigin
    kind: ChargeKind
    """`FULL` si cubrió todo lo que el cliente tenía disponible; `PARTIAL` si fue un abono."""
    applied_as: AppliedAs
    late: bool
    """Recibido fuera de tiempo: después de la vigencia de su cobro."""
    lines: tuple[ReceiptLine, ...]
    balance_after_cents: int
    transaction_id: str
    charge_id: str
    tracking_key: str | None = None
    """Clave de rastreo, cuando pey la entregue. Pendiente de la prueba real."""
    charged_by: str | None = None
    """Quién de la tienda creó el cobro. Sin valor si lo creó el cliente o el día de pago."""
    charged_by_label: str | None = None
    demo: bool = False
    """Pago simulado de la tienda de demostración. Nunca se presenta como confirmado por CoDi."""

    def __post_init__(self) -> None:
        if sum(line.cents for line in self.lines) != self.amount_cents:
            raise ValueError("Las líneas del comprobante deben sumar su monto")


def new_folio(pick: Callable[[str], str]) -> str:
    """Folio nuevo: `F-` y 8 caracteres legibles en dos grupos, como `F-7K2Q-93XH`.

    `pick` elige un carácter del alfabeto; en producción es aleatorio y seguro.
    Que sea único lo garantiza la escritura condicional, no esta función.
    """
    raw = "".join(pick(FOLIO_ALPHABET) for _ in range(FOLIO_LENGTH))
    return f"F-{raw[:4]}-{raw[4:]}"


def normalize_folio(text: object) -> str:
    """El folio como se guarda, a partir de lo que alguien tecleó o dictó.

    Acepta minúsculas, espacios, y que falten los guiones o la `F` inicial.
    """
    if not isinstance(text, str):
        raise _invalid()
    raw = "".join(ch for ch in text.upper() if ch.isalnum())
    if len(raw) == FOLIO_LENGTH + 1 and raw.startswith("F"):
        raw = raw[1:]
    if len(raw) != FOLIO_LENGTH or any(ch not in FOLIO_ALPHABET for ch in raw):
        raise _invalid()
    return f"F-{raw[:4]}-{raw[4:]}"


def _invalid() -> ValidationError:
    return ValidationError(
        "Un folio se ve así: F-7K2Q-93XH. Revisa que esté completo.", "INVALID_FOLIO"
    )
