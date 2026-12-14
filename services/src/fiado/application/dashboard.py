"""«Fiado en la calle»: cuánto le deben a la tienda, quién se atrasa y cómo va la semana.

Solo del dueño. Nada aquí recorre las notas del negocio: el total, la antigüedad
y quién debe más salen de la lista de clientes, que guarda la fecha de su nota
abierta más vieja; lo demás, de lecturas por rango de fecha.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from fiado.application.ports import Ledger
from fiado.application.summary import business_zone
from fiado.domain.charges import ChargeOrigin
from fiado.domain.customers import Customer
from fiado.domain.debts import DebtStatus
from fiado.domain.roles import Actor

WEEK_DAYS = 7
CLOSURE_WINDOWS = (7, 30)
"""Los dos periodos de «lo que se cerró»: una semana y un mes, contando hoy."""
TOP_DEBTORS = 10
AGE_BUCKETS: tuple[tuple[str, int | None], ...] = (
    ("UP_TO_7", 7),
    ("FROM_8_TO_15", 15),
    ("FROM_16_TO_30", 30),
    ("OVER_30", None),
)
"""Grupos de antigüedad y su último día. La antigüedad es por cliente, no por
nota: todo su saldo cae en el grupo de su nota abierta más vieja."""
UNNAMED_LABEL = "Sin nombre"


@dataclass(frozen=True, slots=True)
class AgeBucket:
    key: str
    cents: int
    customers: int


@dataclass(frozen=True, slots=True)
class Debtor:
    customer: Customer
    age_days: int
    """Días desde que se anotó su nota abierta más vieja."""


@dataclass(frozen=True, slots=True)
class WeekDay:
    date: str
    noted_cents: int
    collected_cents: int


@dataclass(frozen=True, slots=True)
class PersonActivity:
    """Lo que hizo una persona de la tienda en la semana. Sin su id ni su correo."""

    label: str
    noted_count: int
    noted_cents: int
    charged_count: int
    """Cobros suyos que se pagaron."""
    charged_cents: int


@dataclass(slots=True)
class _Tally:
    label: str = UNNAMED_LABEL
    noted_count: int = 0
    noted_cents: int = 0
    charged_count: int = 0
    charged_cents: int = 0


@dataclass(frozen=True, slots=True)
class ClosureShare:
    """De lo que se cerró en un periodo: cuánto entró por CoDi y cuánto se cerró por fuera.

    CoDi es todo pago registrado en el periodo, también los abonos a notas que
    siguen abiertas. Por fuera es lo que faltaba de cada nota cerrada como «se
    pagó por fuera». Lo cancelado y lo perdonado no entran.
    """

    days: int
    codi_cents: int
    outside_cents: int
    outside_count: int

    @property
    def total_cents(self) -> int:
        return self.codi_cents + self.outside_cents

    @property
    def codi_percent(self) -> int | None:
        """Entero de 0 a 100; los dos porcentajes siempre suman 100. Sin cierres, no hay."""
        if self.total_cents == 0:
            return None
        return (self.codi_cents * 100 + self.total_cents // 2) // self.total_cents

    @property
    def outside_percent(self) -> int | None:
        codi = self.codi_percent
        return None if codi is None else 100 - codi


@dataclass(frozen=True, slots=True)
class Dashboard:
    date: str
    total_cents: int
    owing_customers: int
    aging: Sequence[AgeBucket]
    top_debtors: Sequence[Debtor]
    week: Sequence[WeekDay]
    """Los últimos siete días, del más viejo a hoy."""
    week_noted_cents: int
    week_collected_cents: int
    collected_by_origin: Mapping[str, int]
    people: Sequence[PersonActivity]
    disputed_count: int
    disputed_cents: int
    closures: Sequence[ClosureShare]


def age_bucket(age_days: int) -> str:
    for key, last_day in AGE_BUCKETS:
        if last_day is None or age_days <= last_day:
            return key
    raise AssertionError("el último grupo no tiene límite")


class Dashboards:
    def __init__(
        self, *, ledger: Ledger, clock: Callable[[], int], zone: ZoneInfo | None = None
    ) -> None:
        self._ledger = ledger
        self._clock = clock
        self._zone = zone or business_zone(None)

    def get(self, actor: Actor) -> Dashboard:
        actor.require_owner()
        today = self._day(self._clock())
        tomorrow = self._midnight(today + timedelta(days=1))
        week_start = self._midnight(today - timedelta(days=WEEK_DAYS - 1))
        longest = max(CLOSURE_WINDOWS)
        month_start = self._midnight(today - timedelta(days=longest - 1))

        customers = self._ledger.list_customers()
        receipts = self._ledger.list_receipts_issued_between(month_start, tomorrow)
        closures = self._ledger.list_outside_closures_between(month_start, tomorrow)
        noted = [
            debt
            for debt in self._ledger.list_debts_created_between(week_start, tomorrow)
            if debt.status is not DebtStatus.CANCELLED
        ]
        week_receipts = [receipt for receipt in receipts if receipt.issued_at >= week_start]

        owing = [customer for customer in customers if customer.owes]
        debtors = [Debtor(customer, self._age(customer, today)) for customer in owing]
        aging = {key: [0, 0] for key, _ in AGE_BUCKETS}
        for debtor in debtors:
            bucket = aging[age_bucket(debtor.age_days)]
            bucket[0] += debtor.customer.balance_cents
            bucket[1] += 1
        debtors.sort(key=lambda d: (-d.customer.balance_cents, d.customer.name.casefold()))

        days = {
            (today - timedelta(days=back)).isoformat(): [0, 0]
            for back in range(WEEK_DAYS - 1, -1, -1)
        }
        # La lectura es por el segundo del identificador; la fecha de la nota sale de
        # otra lectura del reloj. Si una queda fuera de la semana, no cuenta.
        noted = [debt for debt in noted if self._day(debt.created_at).isoformat() in days]
        for debt in noted:
            days[self._day(debt.created_at).isoformat()][0] += debt.amount_cents
        by_origin = {origin.value: 0 for origin in ChargeOrigin}
        for receipt in week_receipts:
            days[self._day(receipt.issued_at).isoformat()][1] += receipt.amount_cents
            by_origin[receipt.origin.value] += receipt.amount_cents

        # Por persona de la tienda. Lo que cobró el cliente desde su celular o el
        # día de pago no es de nadie: se ve en «cómo cobró».
        people: dict[str, _Tally] = {}

        def person(user_id: str, label: str | None) -> _Tally:
            tally = people.setdefault(user_id, _Tally())
            tally.label = label or tally.label
            return tally

        for debt in noted:
            tally = person(debt.created_by, debt.created_by_label)
            tally.noted_count += 1
            tally.noted_cents += debt.amount_cents
        for receipt in week_receipts:
            if receipt.origin is ChargeOrigin.COUNTER and receipt.charged_by:
                tally = person(receipt.charged_by, receipt.charged_by_label)
                tally.charged_count += 1
                tally.charged_cents += receipt.amount_cents
        activity = [
            PersonActivity(
                tally.label, tally.noted_count, tally.noted_cents,
                tally.charged_count, tally.charged_cents,
            )
            for tally in people.values()
        ]  # fmt: skip
        activity.sort(key=lambda p: (-(p.noted_cents + p.charged_cents), p.label.casefold()))

        shares = []
        for window in CLOSURE_WINDOWS:
            start = self._midnight(today - timedelta(days=window - 1))
            outside = [closure for closure in closures if closure.closed_at >= start]
            shares.append(
                ClosureShare(
                    days=window,
                    codi_cents=sum(r.amount_cents for r in receipts if r.issued_at >= start),
                    outside_cents=sum(closure.cents for closure in outside),
                    outside_count=len(outside),
                )
            )

        return Dashboard(
            date=today.isoformat(),
            total_cents=sum(customer.balance_cents for customer in owing),
            owing_customers=len(owing),
            aging=[AgeBucket(key, cents, count) for key, (cents, count) in aging.items()],
            top_debtors=debtors[:TOP_DEBTORS],
            week=[WeekDay(day, noted, paid) for day, (noted, paid) in days.items()],
            week_noted_cents=sum(debt.amount_cents for debt in noted),
            week_collected_cents=sum(receipt.amount_cents for receipt in week_receipts),
            collected_by_origin=by_origin,
            people=activity,
            disputed_count=sum(customer.disputed_count for customer in customers),
            disputed_cents=sum(customer.disputed_cents for customer in customers),
            closures=shares,
        )

    def _age(self, customer: Customer, today: date) -> int:
        """Días que lleva abierta su nota más vieja, en días de calendario del negocio."""
        oldest = customer.oldest_open_debt_at
        if oldest is None:
            return 0
        return max(0, (today - self._day(oldest)).days)

    def _day(self, moment: int) -> date:
        return datetime.fromtimestamp(moment, tz=self._zone).date()

    def _midnight(self, day: date) -> int:
        return int(datetime(day.year, day.month, day.day, tzinfo=self._zone).timestamp())
