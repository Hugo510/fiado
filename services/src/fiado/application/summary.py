"""Corte del día e historial. El dinero acumulado es solo del dueño."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone

from fiado.application.ports import Ledger, PaymentRecord
from fiado.domain.errors import ValidationError
from fiado.domain.roles import Actor

DEFAULT_UTC_OFFSET_MINUTES = -360
"""Hora del centro de México (UTC-6, sin horario de verano)."""


@dataclass(frozen=True, slots=True)
class DaySummary:
    date: str
    is_today: bool
    collected_cents: int
    """Pagos del día que saldaron un cobro."""
    collected_count: int
    noted_cents: int
    """Fiado anotado ese día, sin contar lo cancelado."""
    noted_count: int
    exception_cents: int
    """Dinero recibido ese día que no saldó nada y espera en la bandeja."""
    exception_count: int
    outstanding_cents: int
    """Lo que deben hoy todos los clientes. No depende del día consultado."""
    owing_customers: int
    open_exceptions: int
    """Casos por revisar en la bandeja, de cualquier día."""
    payments: Sequence[PaymentRecord]
    """Pagos del día, del más reciente al más antiguo."""


class Summaries:
    def __init__(
        self,
        *,
        ledger: Ledger,
        clock: Callable[[], int],
        utc_offset_minutes: int = DEFAULT_UTC_OFFSET_MINUTES,
    ) -> None:
        self._ledger = ledger
        self._clock = clock
        self._zone = timezone(timedelta(minutes=utc_offset_minutes))

    def day(self, actor: Actor, day: str | None = None) -> DaySummary:
        actor.require_owner()
        today = datetime.fromtimestamp(self._clock(), tz=self._zone).date()
        chosen = _parse(day) if day else today
        if chosen > today:
            raise ValidationError("Ese día todavía no llega.", "INVALID_DATE")
        start = int(datetime(chosen.year, chosen.month, chosen.day, tzinfo=self._zone).timestamp())
        end = start + 24 * 60 * 60

        payments = sorted(
            (p for p in self._ledger.list_payments() if start <= p.paid_at < end),
            key=lambda p: p.paid_at,
            reverse=True,
        )
        settled = [p for p in payments if p.settled]
        pending = [p for p in payments if not p.settled]
        noted = [
            debt
            for debt in self._ledger.list_debts()
            if start <= debt.created_at < end and debt.status.value != "CANCELLED"
        ]
        owing = [c for c in self._ledger.list_customers() if c.owes]
        return DaySummary(
            date=chosen.isoformat(),
            is_today=chosen == today,
            collected_cents=sum(p.amount_cents for p in settled),
            collected_count=len(settled),
            noted_cents=sum(debt.amount_cents for debt in noted),
            noted_count=len(noted),
            exception_cents=sum(p.amount_cents for p in pending),
            exception_count=len(pending),
            outstanding_cents=sum(c.balance_cents for c in owing),
            owing_customers=len(owing),
            open_exceptions=sum(1 for e in self._ledger.list_exceptions() if e.is_open),
            payments=payments,
        )


def _parse(day: str) -> date:
    try:
        return datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=UTC).date()
    except ValueError:
        raise ValidationError("La fecha debe ser AAAA-MM-DD.", "INVALID_DATE") from None
