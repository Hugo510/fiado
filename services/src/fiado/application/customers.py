"""Casos de uso de clientes y sus deudas."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from fiado.application.ports import Ledger
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer, new_customer, require_credit_limit
from fiado.domain.debts import Debt, DebtStatus, ForgiveReason, new_debt
from fiado.domain.errors import NotFound
from fiado.domain.roles import Actor

RECENT_PAID_SECONDS = 24 * 60 * 60
"""El empleado ve "pagado" durante un día; el historial completo es del dueño."""


@dataclass(frozen=True, slots=True)
class CustomerDebts:
    customer: Customer
    debts: Sequence[Debt]
    pending_charges: Sequence[Charge] = ()
    """Sus cobros en curso. Los agrega quien arma la respuesta."""
    held_charge_ids: frozenset[str] = frozenset()
    """De esos cobros, los que ya recibieron un pago que está por revisar."""


class Customers:
    def __init__(
        self,
        *,
        ledger: Ledger,
        clock: Callable[[], int],
        new_id: Callable[[], str],
        credit_limits_enabled: Callable[[], bool] = lambda: True,
    ):
        self._ledger = ledger
        self._clock = clock
        self._new_id = new_id
        self._credit_limits_enabled = credit_limits_enabled

    def register(self, *, name: object, phone: object, consent: object) -> Customer:
        customer = new_customer(
            customer_id=self._new_id(), name=name, phone=phone, consent=consent, now=self._clock()
        )
        self._ledger.add_customer(customer)
        return customer

    def list(self) -> Sequence[Customer]:
        """Primero quien debe, y entre ellos por nombre."""
        customers = self._ledger.list_customers()
        return sorted(customers, key=lambda c: (not c.owes, c.name.casefold()))

    def record_debt(
        self, actor: Actor, *, customer_id: object, concept: object, amount_cents: object
    ) -> Debt:
        debt = new_debt(
            debt_id=self._new_id(),
            customer_id=self._customer(customer_id).id,
            concept=concept,
            amount_cents=amount_cents,
            created_by=actor.user_id,
            now=self._clock(),
            created_by_label=actor.label,
        )
        # La regla del límite la aplica la libreta, como condición de la misma escritura.
        self._ledger.add_debt(debt, enforce_credit_limit=self._credit_limits_enabled())
        return debt

    def set_credit_limit(self, actor: Actor, customer_id: str, limit_cents: object) -> Customer:
        """Fija, cambia o quita (`None`) el límite de crédito. Solo la dueña.

        Puede quedar abajo de lo que ya debe: no se le fía más hasta que pague.
        """
        actor.require_owner()
        return self._ledger.set_credit_limit(
            self._customer(customer_id).id, require_credit_limit(limit_cents)
        )

    def debts_of(self, actor: Actor, customer_id: str) -> CustomerDebts:
        """El dueño ve todo el historial; el empleado, lo que se debe y lo recién pagado."""
        customer = self._customer(customer_id)
        debts = self._ledger.list_customer_debts(customer.id)
        if not actor.is_owner:
            recent = self._clock() - RECENT_PAID_SECONDS
            debts = [
                debt
                for debt in debts
                if debt.counts_in_balance
                or (debt.status is DebtStatus.PAID and (debt.closed_at or 0) >= recent)
            ]
        return CustomerDebts(customer, debts)

    def cancel_debt(self, actor: Actor, debt_id: str) -> Debt:
        actor.require_owner()
        debt = self._ledger.get_debt(debt_id)
        if debt is None:
            raise NotFound("No encontramos esa deuda.", "DEBT_NOT_FOUND")
        now = self._clock()
        cancelled = debt.cancel(now, by=actor.user_id)
        self._ledger.cancel_debt(debt, at=now, by=actor.user_id)
        return cancelled

    def forgive_debt(self, actor: Actor, debt_id: str) -> Debt:
        """Perdona el resto de una nota con pago parcial. No cuenta como cobrado."""
        actor.require_owner()
        debt = self._ledger.get_debt(debt_id)
        if debt is None:
            raise NotFound("No encontramos esa deuda.", "DEBT_NOT_FOUND")
        now = self._clock()
        forgiven = debt.forgive(by=actor.user_id, at=now)
        self._ledger.forgive_debt(debt, by=actor.user_id, at=now)
        return forgiven

    def settle_outside(self, actor: Actor, debt_id: str) -> Debt:
        """«Se pagó por fuera»: cierra lo que falta de la nota sin que sea un pago.

        Lo puede hacer el dueño o un empleado; queda quién y cuándo. No genera
        comprobante ni cuenta como cobrado.
        """
        debt = self._ledger.get_debt(debt_id)
        if debt is None:
            raise NotFound("No encontramos esa deuda.", "DEBT_NOT_FOUND")
        now = self._clock()
        settled = debt.settle_outside(by=actor.user_id, at=now)
        self._ledger.forgive_debt(
            debt,
            by=actor.user_id,
            at=now,
            reason=ForgiveReason.SETTLED_OUTSIDE,
            by_label=actor.label,
        )
        return settled

    def _customer(self, customer_id: object) -> Customer:
        customer = self._ledger.get_customer(customer_id) if isinstance(customer_id, str) else None
        if customer is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        return customer
