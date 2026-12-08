"""Notas de fiado (deudas). La nota es el objeto central: un cobro existe para pagarlas.

Una nota se paga en una o varias partes. Lo que un cobro vigente ya apartó no
puede entrar en otro cobro: «en cobro» no es un estado, es `reserved_cents > 0`.
"""

from collections.abc import Collection, Iterable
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
    """Lo que faltaba dejó de deberse sin un pago: se perdonó o se pagó por fuera."""


class ForgiveReason(StrEnum):
    """Por qué una nota quedó `FORGIVEN`. Ninguno es un pago ni cuenta como cobrado."""

    FORGIVEN = "FORGIVEN"
    """El dueño perdonó el resto de una nota con pago parcial."""
    SETTLED_OUTSIDE = "SETTLED_OUTSIDE"
    """«Se pagó por fuera»: la tienda dice que lo que faltaba se arregló sin Fiado."""


class DisputeReason(StrEnum):
    """Los motivos fijos de «No reconozco esta nota». No hay texto libre."""

    NOT_ME = "NOT_ME"
    WRONG_AMOUNT = "WRONG_AMOUNT"
    ALREADY_PAID = "ALREADY_PAID"


class DisputeResolution(StrEnum):
    """Cómo cerró la tienda una duda."""

    KEPT = "KEPT"
    """«Sí es suya»: la nota se mantiene y vuelve a los cobros."""
    CANCELLED = "CANCELLED"
    FORGIVEN = "FORGIVEN"
    SETTLED_OUTSIDE = "SETTLED_OUTSIDE"


@dataclass(frozen=True, slots=True)
class Debt:
    id: str
    customer_id: str
    concept: str
    amount_cents: int
    created_by: str
    created_at: int
    status: DebtStatus = DebtStatus.OPEN
    created_by_label: str | None = None
    """Cómo se nombra a quien la anotó, guardado al anotar. Nunca un correo."""
    paid_cents: int = 0
    """Lo que ya confirmó pey para esta nota."""
    reserved_cents: int = 0
    """Lo que tienen apartado los cobros pendientes."""
    forgiven_cents: int = 0
    forgiven_by: str | None = None
    forgive_reason: ForgiveReason | None = None
    closed_at: int | None = None
    """Cuándo se pagó completa, se canceló o se perdonó."""
    disputed_at: int | None = None
    """Cuándo dijo el cliente «No la reconozco». Si él quita la duda, se borra."""
    dispute_reason: DisputeReason | None = None
    dispute_resolved_at: int | None = None
    """Cuándo la resolvió la tienda. Una duda resuelta no se vuelve a marcar."""
    dispute_resolution: DisputeResolution | None = None
    dispute_resolved_by: str | None = None
    stored_available_cents: int | None = None
    """El disponible tal como está guardado, que es la condición de apartar.
    Solo lo trae el adaptador de la tabla; el verificador lo compara con el calculado."""

    @property
    def remaining_cents(self) -> int:
        """Lo que falta por pagar. Una nota cerrada ya no debe nada."""
        if self.status is not DebtStatus.OPEN:
            return 0
        return self.amount_cents - self.paid_cents - self.forgiven_cents

    @property
    def in_dispute(self) -> bool:
        """El cliente no la reconoce y la tienda aún no la resuelve."""
        return (
            self.status is DebtStatus.OPEN
            and self.disputed_at is not None
            and self.dispute_resolved_at is None
        )

    @property
    def disputed_cents(self) -> int:
        """La duda cubre lo que falta de la nota."""
        return self.remaining_cents if self.in_dispute else 0

    @property
    def available_cents(self) -> int:
        """Lo que todavía puede entrar en un cobro nuevo. En duda, nada."""
        if self.in_dispute:
            return 0
        return self.remaining_cents - self.reserved_cents

    @property
    def counts_in_balance(self) -> bool:
        return self.status is DebtStatus.OPEN

    def reserve(self, cents: int) -> "Debt":
        """Un cobro aparta una parte. Nunca más de lo disponible."""
        self._require_open()
        if self.in_dispute:
            raise Conflict(
                "El cliente no reconoce esa nota. No entra en cobros mientras se revisa.",
                "DEBT_DISPUTED",
            )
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

    def cancel(self, at: int, *, by: str | None = None) -> "Debt":
        self._require_open("solo se cancela una nota abierta")
        if self.paid_cents:
            raise Conflict(
                "Esta nota ya tiene un pago. Puedes perdonar el resto.", "DEBT_PARTLY_PAID"
            )
        self._require_nothing_reserved()
        closed = self._dispute_closed(DisputeResolution.CANCELLED, by=by, at=at)
        return replace(closed, status=DebtStatus.CANCELLED, closed_at=at)

    def forgive(self, *, by: str, at: int) -> "Debt":
        """Perdona lo que falta de una nota con pago parcial. No es un cobro."""
        self._require_open("solo se perdona una nota abierta")
        if not self.paid_cents:
            raise Conflict("Esta nota no tiene pagos. Puedes cancelarla.", "DEBT_NOT_PARTLY_PAID")
        return self._forgiven(ForgiveReason.FORGIVEN, by=by, at=at)

    def settle_outside(self, *, by: str, at: int) -> "Debt":
        """«Se pagó por fuera»: lo que falta deja de deberse. No es un pago:
        no hay comprobante, no cuenta como cobrado y queda quién lo dijo y cuándo."""
        self._require_open("ya está cerrada")
        return self._forgiven(ForgiveReason.SETTLED_OUTSIDE, by=by, at=at)

    def _forgiven(self, reason: ForgiveReason, *, by: str, at: int) -> "Debt":
        self._require_nothing_reserved()
        forgiven = self.remaining_cents
        closed = self._dispute_closed(DisputeResolution(reason.value), by=by, at=at)
        return replace(
            closed,
            status=DebtStatus.FORGIVEN,
            forgiven_cents=forgiven,
            forgiven_by=by,
            forgive_reason=reason,
            closed_at=at,
        )

    # --- «No reconozco esta nota» -------------------------------------------------

    def dispute(self, reason: DisputeReason, *, at: int) -> "Debt":
        """El cliente dice que no es suya. Mientras tanto ningún cobro la toma."""
        self._require_open()
        if self.dispute_resolved_at is not None:
            raise Conflict(
                "La tienda ya revisó esta nota. Si sigues con la duda, coméntalo ahí.",
                "DISPUTE_RESOLVED",
            )
        if self.in_dispute:
            raise Conflict("Esta nota ya está en duda.", "DEBT_ALREADY_DISPUTED")
        self._require_nothing_reserved()
        return replace(self, disputed_at=at, dispute_reason=reason)

    def withdraw_dispute(self) -> "Debt":
        """El cliente quita su duda antes de que la tienda la resuelva."""
        self._require_in_dispute()
        return replace(self, disputed_at=None, dispute_reason=None)

    def keep(self, *, by: str, at: int) -> "Debt":
        """«Sí es suya»: la tienda la mantiene y vuelve a los cobros."""
        self._require_in_dispute()
        return self._dispute_closed(DisputeResolution.KEPT, by=by, at=at)

    def _dispute_closed(self, resolution: DisputeResolution, *, by: str | None, at: int) -> "Debt":
        """Cerrar una nota en duda, por el camino que sea, resuelve la duda."""
        if not self.in_dispute:
            return self
        return replace(
            self, dispute_resolved_at=at, dispute_resolution=resolution, dispute_resolved_by=by
        )

    def _require_in_dispute(self) -> None:
        if not self.in_dispute:
            raise Conflict("Esta nota no está en duda.", "DEBT_NOT_DISPUTED")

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
    created_by_label: str | None = None,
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
        created_by_label=created_by_label,
    )


def oldest_open_at(debts: Iterable[Debt], excluding: Collection[str] = ()) -> int | None:
    """Cuándo se anotó la nota abierta más vieja, sin contar las que se están cerrando.

    Una nota en duda sigue abierta y cuenta. Sin notas abiertas no hay fecha.
    """
    dates = [
        debt.created_at for debt in debts if debt.counts_in_balance and debt.id not in excluding
    ]
    return min(dates) if dates else None
