"""Día de pago: cada cuándo le toca pagar a un cliente y cuándo sale su cobro.

Todo aquí es puro: fechas y horas ya vienen en la zona del negocio. Quien
llama convierte el reloj (segundos Unix) con `zoneinfo`.
"""

import calendar
from dataclasses import dataclass
from datetime import date, time, timedelta
from enum import StrEnum

from fiado.domain.errors import ValidationError

QUIET_FROM = time(21, 0)
QUIET_UNTIL = time(8, 0)
"""Horario de silencio: de 21:00 a 8:00 no sale ninguna solicitud automática."""
MAX_AUTO_ATTEMPTS = 2
"""Solicitudes automáticas por día de pago. Ninguna más hasta el siguiente."""
DEFAULT_PAYDAY_HOUR = 10
DEFAULT_PAYDAY_RETRY_HOUR = 18
DEFAULT_PAYDAY_PUSH_VALIDITY_SECONDS = 600
MIN_PUSH_VALIDITY_SECONDS = 360
"""El mínimo que documenta pey. El máximo no está documentado: queda configurable."""
MAX_PUSH_VALIDITY_SECONDS = 24 * 60 * 60
PAYRUN_RETENTION_DAYS = 90
SYSTEM_ACTOR = "system:payday"
SEED_PHONE_PREFIX = "55000001"
"""Los celulares ficticios de la siembra: 55 0000 0100 a 0199. No son de nadie."""
LAST_DAY = "LAST"
WEEKDAYS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")


class Frequency(StrEnum):
    WEEKLY = "WEEKLY"
    """Cada semana, un día de la semana (1 lunes … 7 domingo)."""
    BIWEEKLY = "BIWEEKLY"
    """Cada quincena: el 15 y el último día del mes."""
    MONTHLY = "MONTHLY"
    """Cada mes: un día del 1 al 28, o el último."""


@dataclass(frozen=True, slots=True)
class Payday:
    frequency: Frequency
    day: int | None = None
    """Día de la semana (1 a 7) o del mes (1 a 28). `None`: quincena o último del mes."""

    def encode(self) -> str:
        """Texto estable para guardar: `WEEKLY:5`, `BIWEEKLY`, `MONTHLY:15`, `MONTHLY:LAST`."""
        if self.frequency is Frequency.BIWEEKLY:
            return self.frequency.value
        return f"{self.frequency.value}:{self.day if self.day is not None else LAST_DAY}"

    def falls_on(self, day: date) -> bool:
        last = calendar.monthrange(day.year, day.month)[1]
        if self.frequency is Frequency.WEEKLY:
            return day.isoweekday() == self.day
        if self.frequency is Frequency.BIWEEKLY:
            return day.day in (15, last)
        return day.day == (self.day if self.day is not None else last)

    def on_or_after(self, day: date) -> date:
        """La primera fecha de pago desde `day`, incluido."""
        candidate = day
        for _ in range(62):  # ninguna frecuencia deja pasar más de un mes
            if self.falls_on(candidate):
                return candidate
            candidate += timedelta(days=1)
        raise AssertionError("inalcanzable")  # pragma: no cover

    def after(self, day: date) -> date:
        """La siguiente fecha de pago después de `day`. Fijado hoy, empieza en la siguiente."""
        return self.on_or_after(day + timedelta(days=1))


def decode_payday(text: str) -> Payday:
    frequency, _, day = text.partition(":")
    return Payday(Frequency(frequency), int(day) if day and day != LAST_DAY else None)


def new_payday(frequency: object, day: object = None) -> Payday:
    """Valida lo que mandó la persona. El último día del mes viaja como `"LAST"`."""
    try:
        chosen = Frequency(str(frequency).upper())
    except ValueError:
        raise ValidationError(
            "Elige cada semana, cada quincena o cada mes.", "INVALID_PAYDAY"
        ) from None
    if chosen is Frequency.BIWEEKLY:
        if day is not None:
            raise ValidationError(
                "La quincena cae el 15 y el último día del mes.", "INVALID_PAYDAY"
            )
        return Payday(chosen)
    if chosen is Frequency.MONTHLY and isinstance(day, str) and day.upper() == LAST_DAY:
        return Payday(chosen)
    top = 7 if chosen is Frequency.WEEKLY else 28
    if type(day) is not int or not 1 <= day <= top:
        raise ValidationError(
            "Elige un día de la semana."
            if chosen is Frequency.WEEKLY
            else "Elige un día del 1 al 28, o el último del mes.",
            "INVALID_PAYDAY",
        )
    return Payday(chosen, day)


def is_seed_phone(phone: str) -> bool:
    """Un celular del rango de la siembra: ahí nunca sale una solicitud automática."""
    return phone.startswith(SEED_PHONE_PREFIX)


def in_quiet_hours(at: time) -> bool:
    return at >= QUIET_FROM or at < QUIET_UNTIL


class RunResult(StrEnum):
    SENT = "SENT"
    """Salió una solicitud y sigue vigente o ya venció sin pago."""
    FAILED = "FAILED"
    """pey rechazó la solicitud de ese cliente: no se reintenta ese día."""


@dataclass(frozen=True, slots=True)
class PayRun:
    """Lo que pasó con un cliente en una de sus fechas de pago."""

    customer_id: str
    due_date: str
    """ISO, zona del negocio."""
    attempts: int = 0
    """Solicitudes automáticas de esa fecha. Las manuales no cuentan."""
    last_charge_id: str | None = None
    result: RunResult | None = None
    updated_at: int | None = None


@dataclass(frozen=True, slots=True)
class PaydayHours:
    first: int = DEFAULT_PAYDAY_HOUR
    retry: int = DEFAULT_PAYDAY_RETRY_HOUR

    def of_attempt(self, attempts_so_far: int) -> int | None:
        """La hora desde la que puede salir el siguiente intento, o `None` si ya no hay."""
        if attempts_so_far >= MAX_AUTO_ATTEMPTS:
            return None
        return self.first if attempts_so_far == 0 else self.retry


def require_payday_hours(first: object, retry: object) -> PaydayHours:
    """Las dos horas van fuera del horario de silencio y la segunda después de la primera."""
    for hour in (first, retry):
        if type(hour) is not int or not 0 <= hour <= 23 or in_quiet_hours(time(hour, 0)):
            raise ValidationError(
                "Las horas del día de pago van de las 8 a las 20.", "INVALID_PAYDAY_HOURS"
            )
    if retry <= first:  # type: ignore[operator]
        raise ValidationError("El segundo intento va después del primero.", "INVALID_PAYDAY_HOURS")
    return PaydayHours(first, retry)  # type: ignore[arg-type]


class Skip(StrEnum):
    """Por qué hoy, en este momento, no sale la solicitud automática."""

    NO_CONSENT = "NO_CONSENT"
    NOTHING_AVAILABLE = "NOTHING_AVAILABLE"
    ATTEMPTS_SPENT = "ATTEMPTS_SPENT"
    FAILED_TODAY = "FAILED_TODAY"
    PAID_TODAY = "PAID_TODAY"
    CHARGE_PENDING = "CHARGE_PENDING"
    QUIET_HOURS = "QUIET_HOURS"
    TOO_EARLY = "TOO_EARLY"


def auto_push_skip(
    *,
    auto_push: bool,
    available_cents: int,
    run: PayRun,
    paid_today: bool,
    charge_pending: bool,
    local_time: time,
    hours: PaydayHours,
) -> Skip | None:
    """`None` si en este momento debe salir la solicitud automática; si no, por qué no."""
    if not auto_push:
        return Skip.NO_CONSENT
    if run.result is RunResult.FAILED:
        return Skip.FAILED_TODAY
    if paid_today:
        return Skip.PAID_TODAY
    if available_cents <= 0:
        return Skip.NOTHING_AVAILABLE
    due_hour = hours.of_attempt(run.attempts)
    if due_hour is None:
        return Skip.ATTEMPTS_SPENT
    if charge_pending:
        return Skip.CHARGE_PENDING
    if in_quiet_hours(local_time):
        return Skip.QUIET_HOURS
    if local_time < time(due_hour, 0):
        return Skip.TOO_EARLY
    return None


class TodayStatus(StrEnum):
    """Estado de un cliente en «Hoy cobran»."""

    NO_AUTO = "NO_AUTO"
    SCHEDULED = "SCHEDULED"
    SENT = "SENT"
    PAID = "PAID"
    NOT_PAID = "NOT_PAID"
    FAILED = "FAILED"


def today_status(
    *, auto_push: bool, run: PayRun, paid_today: bool, charge_pending: bool
) -> TodayStatus:
    if paid_today:
        return TodayStatus.PAID
    if charge_pending:
        return TodayStatus.SENT
    if run.result is RunResult.FAILED:
        return TodayStatus.FAILED
    if run.attempts >= MAX_AUTO_ATTEMPTS:
        return TodayStatus.NOT_PAID
    if not auto_push:
        # Un cobro mandado a mano que ya venció también cuenta como «no pagó».
        return TodayStatus.NOT_PAID if run.last_charge_id else TodayStatus.NO_AUTO
    return TodayStatus.SCHEDULED
