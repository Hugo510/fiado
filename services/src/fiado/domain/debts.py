"""Notas de fiado (deudas). La nota es el objeto central: un cobro existe para pagarlas.

Una nota se paga en una o varias partes. Lo que un cobro vigente ya apartó no
puede entrar en otro cobro: «en cobro» no es un estado, es `reserved_cents > 0`.
"""

from dataclasses import dataclass, replace
from enum import StrEnum

from fiado.domain.errors import Conflict, ValidationError

MAX_CONCEPT_LENGTH = 80
MAX_DEBT_CENTS = 10_000_000
"""Tope de captura ($100,000.00) para atrapar dedazos, no una regla de pey."""


class DebtStatus(StrEnum):
    OPEN = "OPEN"
    PAID = "PAID"
    """Se pagó completa: `paid_cents == amount_cents`."""
    CANCELLED = "CANCELLED"
    FORGIVEN = "FORGIVEN"
    """El dueño perdonó el resto de una nota con pago parcial."""


@dataclass(frozen=True, slots=True)
class Debt:
    id: str
    customer_id: str
    concept: str
    amount_cents: int
    created_by: str
    created_at: int
    status: DebtStatus = DebtStatus.OPEN
    paid_cents: int = 0
    """Lo que ya confirmó pey para esta nota."""
    reserved_cents: int = 0
    """Lo que tienen apartado los cobros pendientes."""
    forgiven_cents: int = 0
    forgiven_by: str | None = None
    closed_at: int | None = None
    """Cuándo se pagó completa, se canceló o se perdonó."""

    @property
    def remaining_cents(self) -> int:
        """Lo que falta por pagar. Una nota cerrada ya no debe nada."""
        if self.status is not DebtStatus.OPEN:
            return 0
        return self.amount_cents - self.paid_cents - self.forgiven_cents

    @property
    def available_cents(self) -> int:
        """Lo que todavía puede entrar en un cobro nuevo."""
        return self.remaining_cents - self.reserved_cents

    @property
    def counts_in_balance(self) -> bool:
        return self.status is DebtStatus.OPEN

    def reserve(self, cents: int) -> "Debt":
        """Un cobro aparta una parte. Nunca más de lo disponible."""
        self._require_open()
        if cents <= 0 or cents > self.available_cents:
            raise Conflict("Esa nota ya no tiene esa cantidad disponible.", "DEBT_NOT_AVAILABLE")
        return replace(self, reserved_cents=self.reserved_cents + cents)

    def release(self, cents: int) -> "Debt":
        """El cobro venció o se canceló: lo apartado vuelve a estar disponible."""
        if cents <= 0 or cents > self.reserved_cents:
            raise Conflict("La nota no tiene apartada esa cantidad.", "DEBT_NOT_RESERVED")
        return replace(self, reserved_cents=self.reserved_cents - cents)

    def pay(self, cents: int, at: int) -> "Debt":
        """Un pago confirmado aplica lo que su cobro tenía apartado."""
        self._require_open()
        if cents <= 0 or cents > self.reserved_cents:
            raise Conflict("La nota no tiene apartada esa cantidad.", "DEBT_NOT_RESERVED")
        paid = self.paid_cents + cents
        done = paid == self.amount_cents
        return replace(
            self,
            paid_cents=paid,
            reserved_cents=self.reserved_cents - cents,
            status=DebtStatus.PAID if done else DebtStatus.OPEN,
            closed_at=at if done else None,
        )

    def cancel(self, at: int) -> "Debt":
        self._require_open("solo se cancela una nota abierta")
        if self.paid_cents:
            raise Conflict(
                "Esta nota ya tiene un pago. Puedes perdonar el resto.", "DEBT_PARTLY_PAID"
            )
        self._require_nothing_reserved()
        return replace(self, status=DebtStatus.CANCELLED, closed_at=at)

    def forgive(self, *, by: str, at: int) -> "Debt":
        """Perdona lo que falta de una nota con pago parcial. No es un cobro."""
        self._require_open("solo se perdona una nota abierta")
        if not self.paid_cents:
            raise Conflict("Esta nota no tiene pagos. Puedes cancelarla.", "DEBT_NOT_PARTLY_PAID")
        self._require_nothing_reserved()
        return replace(
            self,
            status=DebtStatus.FORGIVEN,
            forgiven_cents=self.remaining_cents,
            forgiven_by=by,
            closed_at=at,
        )

    def _require_open(self, why: str = "ya está cerrada") -> None:
        if self.status is not DebtStatus.OPEN:
            raise Conflict(f"La nota {why}.", "DEBT_NOT_OPEN")

    def _require_nothing_reserved(self) -> None:
        if self.reserved_cents:
            raise Conflict(
                "Esta nota tiene un cobro en curso. Espera a que termine o cancélalo.",
                "DEBT_RESERVED",
            )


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
