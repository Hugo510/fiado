"""Un negocio dado de alta por su dueña, con la cuenta donde recibe sus cobros.

De la cuenta solo se guarda lo que hace falta para operar: el identificador
que le dio pey, los últimos cuatro dígitos de la CLABE, su estado y las fechas.
La CLABE completa y el nombre del titular viajan a pey y no se guardan.
"""

import re
from dataclasses import dataclass, replace
from enum import StrEnum

from fiado.domain.errors import ValidationError

MAX_STORE_NAME_LENGTH = 60
MAX_HOLDER_LENGTH = 120
_STORE_ID = re.compile(r"t[0-9a-f]{16}")

ACTIVATION_NOTICE = "Banxico la activa en hasta 5 días hábiles."


class CodiStatus(StrEnum):
    """Estado de la cuenta en CoDi, tal como lo reporta pey."""

    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    ACTIVE = "ACTIVE"
    ERROR = "ERROR"


class Entity(StrEnum):
    BUSINESS = "BUSINESS"
    PERSON = "PERSON"


def codi_status(value: object) -> CodiStatus:
    """Un estado que pey mande y no conozcamos se trata como «en proceso»: no se cobra."""
    try:
        return CodiStatus(str(value))
    except ValueError:
        return CodiStatus.PROCESSING


@dataclass(frozen=True, slots=True)
class BankAccount:
    """La cuenta registrada en pey, sin la CLABE."""

    pey_id: str
    clabe_last4: str
    status: CodiStatus
    registered_at: int
    checked_at: int
    activated_at: int | None = None
    error_message: str | None = None

    @property
    def can_collect(self) -> bool:
        return self.status is CodiStatus.ACTIVE

    @property
    def settled(self) -> bool:
        """Ya no cambia sola: no hace falta volver a preguntarle a pey."""
        return self.status in (CodiStatus.ACTIVE, CodiStatus.ERROR)

    def checked(
        self, status: CodiStatus, *, at: int, error_message: str | None = None
    ) -> "BankAccount":
        activated = self.activated_at
        if status is CodiStatus.ACTIVE and activated is None:
            activated = at
        return replace(
            self,
            status=status,
            checked_at=at,
            activated_at=activated,
            error_message=(error_message or None) if status is CodiStatus.ERROR else None,
        )


@dataclass(frozen=True, slots=True)
class Store:
    id: str
    name: str
    owner_id: str
    created_at: int
    bank_account: BankAccount


@dataclass(frozen=True, slots=True)
class StoreApplication:
    """Lo que la dueña escribe al dar de alta su tienda, ya validado."""

    store_name: str
    holder: str
    clabe: str
    entity: Entity


def is_store_id(value: object) -> bool:
    return isinstance(value, str) and _STORE_ID.fullmatch(value) is not None


def _text(value: object, limit: int, message: str, code: str) -> str:
    text = " ".join(value.split()) if isinstance(value, str) else ""
    if not text or len(text) > limit:
        raise ValidationError(message, code)
    return text


def new_application(
    *, store_name: object, holder: object, clabe: object, entity: object
) -> StoreApplication:
    from fiado.domain.clabe import require_clabe

    name = _text(
        store_name,
        MAX_STORE_NAME_LENGTH,
        f"Escribe el nombre de tu tienda (máximo {MAX_STORE_NAME_LENGTH} letras).",
        "INVALID_STORE_NAME",
    )
    owner = _text(
        holder,
        MAX_HOLDER_LENGTH,
        "Escribe el nombre del titular de la cuenta, como aparece en el banco.",
        "INVALID_HOLDER",
    )
    try:
        kind = Entity(str(entity))
    except ValueError:
        raise ValidationError(
            "Indica si la cuenta es de una persona o de una empresa.", "INVALID_ENTITY"
        ) from None
    return StoreApplication(store_name=name, holder=owner, clabe=require_clabe(clabe), entity=kind)
