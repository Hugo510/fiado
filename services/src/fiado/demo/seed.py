"""Siembra de la tienda de demostración.

Todo es ficticio: nombres inventados y celulares del rango 55 5555 01xx, que
no se asigna a nadie. La siembra usa los mismos casos de uso que la aplicación
(anotar, cobrar, pagar, poner en duda), con el reloj puesto en el pasado, así
que lo sembrado cumple el invariante de saldos igual que lo hecho a mano.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from fiado.application.charges import Charges
from fiado.application.customers import Customers
from fiado.application.disputes import Disputes
from fiado.application.paydays import Paydays
from fiado.demo.payments import SimulatePayment
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.roles import Actor, Role

DAY = 24 * 60 * 60
HOUR = 60 * 60

OWNER = Actor("demo-owner", Role.OWNER, name="Dueña")
EMPLOYEE = Actor("demo-employee", Role.EMPLOYEE, name="Toño")
"""Quién anotó y quién cobró lo sembrado. Son etiquetas, no cuentas reales."""


@dataclass(frozen=True, slots=True)
class SeedMoment:
    """Los casos de uso con el reloj detenido en un momento."""

    customers: Customers
    charges: Charges
    """Sin el tope diario ni la lista de celulares: la siembra no es uso de la demo."""
    simulate: SimulatePayment
    paydays: Paydays
    disputes: Disputes


@dataclass(frozen=True, slots=True)
class SeedReport:
    customers: int
    debts: int
    payments: int


class DemoSeed:
    def __init__(
        self,
        *,
        at: Callable[[int], SeedMoment],
        clock: Callable[[], int],
        zone: ZoneInfo,
    ) -> None:
        self._at = at
        self._clock = clock
        self._zone = zone
        self._debts = 0
        self._payments = 0

    def execute(self) -> SeedReport:
        now = self._clock()
        self._debts = self._payments = 0

        # 1. Debe desde hace más de un mes, abonó una vez y hoy es su día de pago.
        lupita = self._customer(now - 40 * DAY, "Lupita Hernández Ficticia", "5555550101")
        self._note(now - 35 * DAY, lupita, "Despensa de la quincena", 48_000, OWNER)
        self._pay(now - 20 * DAY, lupita, 20_000, OWNER)
        self._note(now - 3 * DAY, lupita, "Refrescos y botana", 9_550, EMPLOYEE)
        self._payday_today(now, lupita)

        # 2. Debe poco y reciente.
        chuy = self._customer(now - 30 * DAY, "Chuy Ramírez Inventado", "5555550102")
        self._note(now - 12 * DAY, chuy, "Garrafón y tortillas", 13_000, EMPLOYEE)
        fresh = self._note(now - 2 * HOUR, chuy, "Pan dulce", 4_200, EMPLOYEE)

        # 3. Ya pagó una nota completa y puso otra en duda desde su celular.
        rosa = self._customer(now - 25 * DAY, "Rosa Deprueba Luna", "5555550103")
        self._note(now - 20 * DAY, rosa, "Abarrotes", 25_000, OWNER)
        self._pay(now - 18 * DAY, rosa, 25_000, EMPLOYEE)
        self._note(now - 9 * DAY, rosa, "Mandado de la semana", 31_000, EMPLOYEE)
        doubted = self._note(now - 2 * DAY, rosa, "Huevo y leche", 6_000, EMPLOYEE)
        at_dispute = self._at(now - DAY)
        at_dispute.disputes.mark(self._reload(at_dispute, rosa), doubted.id, "WRONG_AMOUNT")

        # 4. Pagó todo hace un rato: sale en el corte de hoy, separado como simulado.
        beto = self._customer(now - 10 * DAY, "Beto Imaginario Soto", "5555550104")
        self._note(now - 5 * DAY, beto, "Cigarros y refresco", 7_500, EMPLOYEE)
        self._pay(self._earlier_today(now), beto, 7_500, EMPLOYEE)

        # 5. La cuenta más vieja, con dos abonos.
        carmen = self._customer(now - 50 * DAY, "Carmen Ejemplo Ríos", "5555550105")
        self._note(now - 45 * DAY, carmen, "Útiles y despensa", 90_000, OWNER)
        self._pay(now - 30 * DAY, carmen, 30_000, OWNER)
        self._pay(now - 10 * DAY, carmen, 20_000, EMPLOYEE)

        # 6. Una nota que se cerró como pagada por fuera.
        tono = self._customer(now - 8 * DAY, "Antonio Ficción Mora", "5555550106")
        outside = self._note(now - 6 * DAY, tono, "Botana", 5_500, EMPLOYEE)
        self._at(now - 4 * DAY).customers.settle_outside(EMPLOYEE, outside.id)

        # 7. Un caso en «Por revisar»: un pago con monto distinto al del cobro.
        earlier = self._at(now - 3 * HOUR // 2)
        charge = earlier.charges.create(EMPLOYEE, debt_ids=[fresh.id], channel="QR")
        earlier.simulate.execute(charge.id, amount_cents=charge.amount_cents - 200)
        earlier.charges.cancel(charge.id)
        self._payments += 1

        return SeedReport(customers=6, debts=self._debts, payments=self._payments)

    def _customer(self, moment: int, name: str, phone: str) -> Customer:
        return self._at(moment).customers.register(name=name, phone=phone, consent=True)

    def _note(self, moment: int, customer: Customer, concept: str, cents: int, by: Actor) -> Debt:
        self._debts += 1
        return self._at(moment).customers.record_debt(
            by, customer_id=customer.id, concept=concept, amount_cents=cents
        )

    def _pay(self, moment: int, customer: Customer, cents: int, by: Actor) -> None:
        """Un cobro con código en el mostrador y su pago simulado un minuto después."""
        charging = self._at(moment)
        charge = charging.charges.create(
            by, customer_id=customer.id, amount_cents=cents, channel="QR"
        )
        self._at(min(moment + 60, self._clock())).simulate.execute(charge.id)
        self._payments += 1

    def _earlier_today(self, now: int) -> int:
        """Hace una hora, sin salirse del día de hoy en la hora del negocio.

        En la primera hora del día, «hace una hora» fue ayer y el pago no
        saldría en el corte de hoy: ahí se usa la medianoche.
        """
        local = datetime.fromtimestamp(now, tz=self._zone)
        midnight = int(local.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
        return max(now - HOUR, midnight)

    def _payday_today(self, now: int, customer: Customer) -> None:
        """«Cada semana» en el día de hoy, fijado hace una semana: hoy le toca."""
        weekday = datetime.fromtimestamp(now, tz=self._zone).isoweekday()
        self._at(now - 7 * DAY).paydays.set_by_store(
            OWNER, customer.id, frequency="WEEKLY", day=weekday
        )

    @staticmethod
    def _reload(moment: SeedMoment, customer: Customer) -> Customer:
        return next(c for c in moment.customers.list() if c.id == customer.id)
