"""Deudas (fiados). La deuda es el objeto central: un cobro existe para saldarlas."""

from dataclasses import dataclass, replace
from enum import StrEnum

from fiado.domain.errors import Conflict, ValidationError

MAX_CONCEPT_LENGTH = 80
MAX_DEBT_CENTS = 10_000_000
"""Tope de captura ($100,000.00) para atrapar dedazos, no una regla de pey."""


class DebtStatus(StrEnum):
    OPEN = "OPEN"
    CHARGING = "CHARGING"
    PAID = "PAID"
    CANCELLED = "CANCELLED"


@dataclass(frozen=True, slots=True)
class Debt:
    id: str
    customer_id: str
    concept: str
    amount_cents: int
    created_by: str
    created_at: int
    status: DebtStatus = DebtStatus.OPEN
    charge_id: str | None = None
    """El cobro que la tiene tomada mientras está en CHARGING, o el que la saldó."""
    closed_at: int | None = None
    """Cuándo se pagó o se canceló."""

    @property
    def counts_in_balance(self) -> bool:
        return self.status in (DebtStatus.OPEN, DebtStatus.CHARGING)

    def start_charging(self, charge_id: str) -> "Debt":
        self._require(DebtStatus.OPEN, "ya se está cobrando o está cerrada")
        return replace(self, status=DebtStatus.CHARGING, charge_id=charge_id)

    def release(self) -> "Debt":
        """El cobro venció o se canceló: la deuda vuelve a estar abierta."""
        self._require(DebtStatus.CHARGING, "no está en cobro")
        return replace(self, status=DebtStatus.OPEN, charge_id=None)

    def pay(self, at: int) -> "Debt":
        self._require(DebtStatus.CHARGING, "no está en cobro")
        return replace(self, status=DebtStatus.PAID, closed_at=at)

    def cancel(self, at: int) -> "Debt":
        self._require(DebtStatus.OPEN, "solo se cancela una deuda abierta")
        return replace(self, status=DebtStatus.CANCELLED, closed_at=at)

    def _require(self, status: DebtStatus, why: str) -> None:
        if self.status is not status:
            raise Conflict(f"La deuda {why}.", "DEBT_NOT_" + status.value)


def new_debt(
    *,
    debt_id: str,
    customer_id: str,
    concept: object,
    amount_cents: object,
    created_by: str,
    now: int,
) -> Debt:
    if type(amount_cents) is not int or amount_cents <= 0:
        raise ValidationError("El monto debe ser mayor a cero.", "INVALID_AMOUNT")
    if amount_cents > MAX_DEBT_CENTS:
        raise ValidationError("El monto es demasiado alto. Revísalo.", "INVALID_AMOUNT")
    if not isinstance(concept, str) or not concept.strip():
        raise ValidationError("Escribe qué se llevó el cliente.", "INVALID_CONCEPT")
    clean = " ".join(concept.split())
    if len(clean) > MAX_CONCEPT_LENGTH:
        raise ValidationError(
            f"El concepto admite hasta {MAX_CONCEPT_LENGTH} caracteres.", "INVALID_CONCEPT"
        )
    return Debt(
        id=debt_id,
        customer_id=customer_id,
        concept=clean,
        amount_cents=amount_cents,
        created_by=created_by,
        created_at=now,
    )
