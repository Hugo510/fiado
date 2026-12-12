"""Bandeja de excepciones: lo que llegó y no saldó nada espera aquí al dueño.

Resolver una excepción no mueve dinero ni cambia deudas: deja constancia de qué
se hizo (por ejemplo, devolver el pago o anotarlo a mano) y la saca de la lista.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from fiado.application.ports import ExceptionRecord, Ledger
from fiado.domain.errors import Conflict, NotFound, ValidationError
from fiado.domain.roles import Actor

NOTE_MIN_LENGTH = 3
NOTE_MAX_LENGTH = 280


_ChargeFacts = tuple[str | None, str | None, int | None]
"""Del cobro de un caso: nombre e id de su cliente, y de cuánto era."""


@dataclass(frozen=True, slots=True)
class ExceptionView:
    record: ExceptionRecord
    customer_name: str | None = None
    """De quién era el cobro al que apuntaba el pago, si se sabe."""
    customer_id: str | None = None
    expected_cents: int | None = None
    """De cuánto era ese cobro: junto al monto recibido dice qué no cuadró."""


@dataclass(frozen=True, slots=True)
class ExceptionTray:
    open: Sequence[ExceptionView]
    """Por revisar, de la más antigua a la más reciente."""
    resolved: Sequence[ExceptionView]
    """Ya cerradas, de la más reciente a la más antigua."""


class Exceptions:
    def __init__(self, *, ledger: Ledger, clock: Callable[[], int]) -> None:
        self._ledger = ledger
        self._clock = clock

    def tray(self, actor: Actor) -> ExceptionTray:
        actor.require_owner()
        records = self._ledger.list_exceptions()
        charges: dict[str, _ChargeFacts] = {}
        views = [self._view(record, charges) for record in records]
        return ExceptionTray(
            open=[view for view in views if view.record.is_open],
            resolved=sorted(
                (view for view in views if not view.record.is_open),
                key=lambda view: view.record.resolved_at or 0,
                reverse=True,
            ),
        )

    def resolve(self, actor: Actor, exception_id: str, *, note: object) -> ExceptionView:
        actor.require_owner()
        text = " ".join(note.split()) if isinstance(note, str) else ""
        if len(text) < NOTE_MIN_LENGTH:
            raise ValidationError("Escribe qué hiciste con este caso.", "NOTE_REQUIRED")
        if len(text) > NOTE_MAX_LENGTH:
            raise ValidationError(
                f"La nota admite hasta {NOTE_MAX_LENGTH} caracteres.", "NOTE_TOO_LONG"
            )
        record = self._ledger.get_exception(exception_id)
        if record is None:
            raise NotFound("No encontramos ese caso.", "EXCEPTION_NOT_FOUND")
        if not record.is_open:
            raise Conflict("Ese caso ya estaba resuelto.", "EXCEPTION_NOT_OPEN")
        self._ledger.resolve_exception(record.id, note=text, by=actor.user_id, at=self._clock())
        resolved = self._ledger.get_exception(record.id) or record
        return self._view(resolved, {})

    def held_charge_ids(self, charge_ids: Sequence[str]) -> frozenset[str]:
        """De estos cobros, los que ya recibieron un pago que sigue por revisar.

        No dice nada del caso: solo deja avisar, en la cuenta del cliente, que
        el cobro ya no está esperando. Sin cobros no lee nada.
        """
        wanted = set(charge_ids)
        if not wanted:
            return frozenset()
        return frozenset(
            record.charge_id
            for record in self._ledger.list_exceptions()
            if record.is_open and record.charge_id in wanted
        )

    def _view(self, record: ExceptionRecord, charges: dict[str, _ChargeFacts]) -> ExceptionView:
        charge_id = record.charge_id
        if not charge_id:
            return ExceptionView(record)
        if charge_id not in charges:
            charge = self._ledger.get_charge(charge_id)
            customer = self._ledger.get_customer(charge.customer_id) if charge else None
            charges[charge_id] = (
                customer.name if customer else None,
                customer.id if customer else None,
                charge.amount_cents if charge else None,
            )
        name, customer_id, expected = charges[charge_id]
        return ExceptionView(record, name, customer_id, expected)
