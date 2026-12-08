"""Corte del día e historial. El dinero acumulado es solo del dueño.

El corte suma los comprobantes del día: por eso siempre cuadra con ellos. El
día de un pago es el día en que se registró, en la zona horaria del negocio.
Cada dato se lee por rango de llave; nada recorre la tabla.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fiado.application.ports import Ledger, PaymentRecord
from fiado.domain.charges import ChargeKind, ChargeOrigin
from fiado.domain.errors import ValidationError
from fiado.domain.roles import Actor

DEFAULT_TIMEZONE = "America/Mexico_City"


def business_zone(name: str | None) -> ZoneInfo:
    """La zona horaria del negocio por su nombre IANA."""
    try:
        return ZoneInfo(name or DEFAULT_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError(f"Zona horaria desconocida: {name!r}") from error


@dataclass(frozen=True, slots=True)
class DaySummary:
    date: str
    is_today: bool
    collected_cents: int
    """Suma de los comprobantes del día, sin los pagos de demostración."""
    collected_count: int
    collected_by_origin: Mapping[str, int]
    """Lo cobrado según de dónde salió el cobro: mostrador, cliente o día de pago."""
    partial_count: int
    """Cuántos de esos pagos fueron abonos."""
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
    simulated_cents: int = 0
    """Pagos de demostración del día: bajaron notas, pero no se movió dinero."""
    simulated_count: int = 0


class Summaries:
    def __init__(
        self, *, ledger: Ledger, clock: Callable[[], int], zone: ZoneInfo | None = None
    ) -> None:
        self._ledger = ledger
        self._clock = clock
        self._zone = zone or business_zone(None)

    def day(self, actor: Actor, day: str | None = None) -> DaySummary:
        actor.require_owner()
        today = datetime.fromtimestamp(self._clock(), tz=self._zone).date()
        chosen = _parse(day) if day else today
        if chosen > today:
            raise ValidationError("Ese día todavía no llega.", "INVALID_DATE")
        start = self._midnight(chosen)
        end = self._midnight(chosen + timedelta(days=1))

        every_receipt = self._ledger.list_receipts_issued_between(start, end)
        # Lo simulado en la tienda de demostración nunca se suma a lo cobrado.
        receipts = [receipt for receipt in every_receipt if not receipt.demo]
        simulated = [receipt for receipt in every_receipt if receipt.demo]
        unsettled = [
            record
            for record in self._ledger.list_exceptions_created_between(start, end)
            if record.amount_cents is not None and record.transaction_id is not None
        ]
        noted = [
            debt
            for debt in self._ledger.list_debts_created_between(start, end)
            if debt.status.value != "CANCELLED"
        ]
        owing = [c for c in self._ledger.list_customers() if c.owes]
        by_origin = {origin.value: 0 for origin in ChargeOrigin}
        for receipt in receipts:
            by_origin[receipt.origin.value] += receipt.amount_cents
        payments = [
            PaymentRecord(
                transaction_id=receipt.transaction_id,
                amount_cents=receipt.amount_cents,
                channel=receipt.channel.value,
                paid_at=receipt.issued_at,
                settled=True,
                customer_name=receipt.customer_first_name,
                charge_id=receipt.charge_id,
                receipt_id=receipt.id,
                folio=receipt.folio,
                origin=receipt.origin.value,
                late=receipt.late,
                demo=receipt.demo,
            )
            for receipt in every_receipt
        ] + [
            PaymentRecord(
                transaction_id=record.transaction_id or "",
                amount_cents=record.amount_cents or 0,
                channel=record.channel or "",
                paid_at=record.created_at,
                settled=False,
                charge_id=record.charge_id,
                exception_reason=record.reason,
            )
            for record in unsettled
        ]
        payments.sort(key=lambda p: (p.paid_at, p.transaction_id), reverse=True)
        return DaySummary(
            date=chosen.isoformat(),
            is_today=chosen == today,
            collected_cents=sum(receipt.amount_cents for receipt in receipts),
            collected_count=len(receipts),
            collected_by_origin=by_origin,
            partial_count=sum(1 for receipt in receipts if receipt.kind is ChargeKind.PARTIAL),
            noted_cents=sum(debt.amount_cents for debt in noted),
            noted_count=len(noted),
            exception_cents=sum(record.amount_cents or 0 for record in unsettled),
            exception_count=len(unsettled),
            outstanding_cents=sum(c.balance_cents for c in owing),
            owing_customers=len(owing),
            open_exceptions=self._ledger.count_open_exceptions(),
            payments=payments,
            simulated_cents=sum(receipt.amount_cents for receipt in simulated),
            simulated_count=len(simulated),
        )

    def _midnight_span(self, day: str) -> int:
        """Segundos que dura ese día en la zona del negocio."""
        chosen = _parse(day)
        return self._midnight(chosen + timedelta(days=1)) - self._midnight(chosen)

    def _midnight(self, day: date) -> int:
        """El primer segundo de ese día en la zona del negocio."""
        return int(datetime(day.year, day.month, day.day, tzinfo=self._zone).timestamp())


def _parse(day: str) -> date:
    try:
        return datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=UTC).date()
    except ValueError:
        raise ValidationError("La fecha debe ser AAAA-MM-DD.", "INVALID_DATE") from None
