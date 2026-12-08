"""«No reconozco esta nota»: el cliente pone una nota en duda y la tienda la resuelve.

La app no decide quién tiene razón. Mientras una nota está en duda sigue
contando en el saldo, pero ningún cobro la toma. Cada paso es una transacción
con condición en la libreta.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from fiado.application.ports import Ledger
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, DisputeReason, DisputeResolution, ForgiveReason
from fiado.domain.errors import Conflict, NotFound, ValidationError
from fiado.domain.roles import Actor


@dataclass(frozen=True, slots=True)
class DisputedDebt:
    customer: Customer
    debt: Debt


@dataclass(frozen=True, slots=True)
class DisputeList:
    """Las notas en duda del negocio, de la duda más vieja a la más nueva."""

    entries: Sequence[DisputedDebt]

    @property
    def total_cents(self) -> int:
        return sum(entry.debt.disputed_cents for entry in self.entries)


class Disputes:
    def __init__(
        self,
        *,
        ledger: Ledger,
        clock: Callable[[], int],
        expire_due_of: Callable[[str], object] = lambda customer_id: None,
    ) -> None:
        self._ledger = ledger
        self._clock = clock
        self._expire_due_of = expire_due_of

    # --- Del lado del cliente -----------------------------------------------------

    def mark(
        self,
        customer: Customer,
        debt_id: str,
        reason: object,
        *,
        before_new: Callable[[], None] = lambda: None,
    ) -> Debt:
        """El cliente marca una de sus notas. `before_new` corre justo antes de
        escribir: ahí va el límite diario, que no cuenta los intentos inválidos."""
        chosen = _reason(reason)
        # Un cobro ya vencido de este cliente suelta lo que apartó antes de revisar.
        self._expire_due_of(customer.id)
        debt = self._own(customer, debt_id)
        now = self._clock()
        disputed = debt.dispute(chosen, at=now)
        before_new()
        self._ledger.dispute_debt(debt, reason=chosen, at=now, customer_name=customer.first_name)
        return disputed

    def withdraw(self, customer: Customer, debt_id: str) -> Debt:
        """El cliente quita su duda mientras la tienda no la haya resuelto."""
        debt = self._own(customer, debt_id)
        withdrawn = debt.withdraw_dispute()
        self._ledger.withdraw_dispute(debt)
        return withdrawn

    # --- Del lado de la tienda ----------------------------------------------------

    def list(self) -> DisputeList:
        """Sale de la lista de clientes y de las notas abiertas de quienes tienen
        algo en duda. No recorre las notas del negocio."""
        entries = [
            DisputedDebt(customer, debt)
            for customer in self._ledger.list_customers()
            if customer.disputed_count > 0
            for debt in self._ledger.list_open_debts(customer.id)
            if debt.in_dispute
        ]
        entries.sort(key=lambda entry: (entry.debt.disputed_at or 0, entry.debt.id))
        return DisputeList(entries)

    def resolve(self, actor: Actor, debt_id: str, resolution: object) -> Debt:
        """«Sí es suya» y «Se pagó por fuera» los decide cualquiera de la tienda;
        cancelar la nota o perdonar lo que falta, solo el dueño."""
        how = _resolution(resolution)
        debt = self._ledger.get_debt(debt_id)
        if debt is None:
            raise NotFound("No encontramos esa nota.", "DEBT_NOT_FOUND")
        if not debt.in_dispute:
            raise Conflict("Esta nota no está en duda.", "DEBT_NOT_DISPUTED")
        now = self._clock()
        by = actor.user_id
        if how is DisputeResolution.KEPT:
            kept = debt.keep(by=by, at=now)
            self._ledger.keep_disputed_debt(debt, by=by, at=now)
            return kept
        if how is DisputeResolution.SETTLED_OUTSIDE:
            settled = debt.settle_outside(by=by, at=now)
            self._ledger.forgive_debt(
                debt,
                by=by,
                at=now,
                reason=ForgiveReason.SETTLED_OUTSIDE,
                by_label=actor.label,
            )
            return settled
        actor.require_owner()
        if how is DisputeResolution.CANCELLED:
            cancelled = debt.cancel(now, by=by)
            self._ledger.cancel_debt(debt, at=now, by=by)
            return cancelled
        forgiven = debt.forgive(by=by, at=now)
        self._ledger.forgive_debt(debt, by=by, at=now)
        return forgiven

    def _own(self, customer: Customer, debt_id: str) -> Debt:
        """Una nota suya. La de otro cliente responde igual que una que no existe."""
        plausible = 0 < len(debt_id) <= 64 and debt_id.isalnum()
        debt = self._ledger.get_debt(debt_id) if plausible else None
        if debt is None or debt.customer_id != customer.id:
            raise NotFound("No encontramos esa nota.", "DEBT_NOT_FOUND")
        return debt


def _reason(value: object) -> DisputeReason:
    try:
        return DisputeReason(value)
    except ValueError:
        raise ValidationError("Elige un motivo de la lista.", "INVALID_DISPUTE_REASON") from None


def _resolution(value: object) -> DisputeResolution:
    try:
        return DisputeResolution(value)
    except ValueError:
        raise ValidationError(
            "Indica cómo se resuelve la duda.", "INVALID_DISPUTE_RESOLUTION"
        ) from None
