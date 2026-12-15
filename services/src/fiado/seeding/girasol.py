"""El escenario de «Tienda El Girasol»: seis clientes ficticios, uno por historia.

Todo es ficticio: nombres inventados, sin acentos, y celulares 55 0000 0101 a
0106. La siembra usa los mismos casos de uso que la aplicación (anotar, cobrar,
poner en duda, cerrar por fuera, fijar el límite), con el reloj puesto en el
pasado, así que lo sembrado cumple el invariante de saldos igual que lo hecho
a mano.

La siembra nunca autoriza el cobro automático: nadie detrás de un celular
ficticio pudo dar ese permiso, y con él encendido el proceso del día de pago
le mandaría una solicitud de cobro a un número que no es de nadie.

Hay dos formas de sembrarlo:

- con pagos simulados (`simulate` presente): la tienda de demostración. Los
  abonos y comprobantes nacen marcados «de demostración».
- sin pagos (`simulate` ausente): una tienda real. Un pago simulado no puede
  existir ahí, así que lo que pide dinero se deja listo y se reporta en
  `pending` para cobrarlo de verdad.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol
from zoneinfo import ZoneInfo

from fiado.application.charges import Charges
from fiado.application.customers import Customers
from fiado.application.disputes import Disputes
from fiado.application.paydays import Paydays
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.payday import SEED_PHONE_PREFIX
from fiado.domain.roles import Actor

DAY = 24 * 60 * 60
HOUR = 60 * 60

STORE_NAME = "Tienda El Girasol"

CHELA = ("Chela Robles", "5500000101")
BETO = ("Beto Saldana", "5500000102")
TONA = ("Tona Villarreal", "5500000103")
MEMO = ("Memo Arellano", "5500000104")
PATY = ("Paty Ochoa", "5500000105")
LALO = ("Lalo Quiroz", "5500000106")
CUSTOMERS = (CHELA, BETO, TONA, MEMO, PATY, LALO)
assert all(phone.startswith(SEED_PHONE_PREFIX) for _, phone in CUSTOMERS)

LALO_LIMIT_CENTS = 50_000
REAL_PAYMENT_CENTS = 100
"""Lo que se deja por cobrar de verdad en una tienda real: un peso."""


class Simulate(Protocol):
    def execute(self, charge_id: str, *, amount_cents: int | None = None) -> Charge: ...


@dataclass(frozen=True, slots=True)
class SeedMoment:
    """Los casos de uso con el reloj detenido en un momento."""

    customers: Customers
    paydays: Paydays
    disputes: Disputes
    charges: Charges | None = None
    """Sin el tope diario ni la lista de celulares: la siembra no es uso de la demo."""
    simulate: Simulate | None = None


@dataclass(frozen=True, slots=True)
class SeedReport:
    customers: int
    debts: int
    payments: int
    skipped: tuple[str, ...] = ()
    """Clientes que ya existían (por su celular) y no se tocaron."""
    pending: tuple[str, ...] = field(default=())
    """Lo que falta cobrar de verdad para completar el escenario."""


class GirasolSeed:
    def __init__(
        self,
        *,
        at: Callable[[int], SeedMoment],
        clock: Callable[[], int],
        zone: ZoneInfo,
        owner: Actor,
        employee: Actor,
        simulate_payments: bool,
    ) -> None:
        self._at = at
        self._clock = clock
        self._zone = zone
        self._owner = owner
        self._employee = employee
        self._simulate = simulate_payments
        self._customers = self._debts = self._payments = 0
        self._pending: list[str] = []

    def execute(self) -> SeedReport:
        now = self._clock()
        owner, employee = self._owner, self._employee
        self._customers = self._debts = self._payments = 0
        self._pending = []
        taken = {customer.phone for customer in self._at(now).customers.list()}
        skipped = tuple(name for name, phone in CUSTOMERS if phone in taken)

        # 1. Hoy es su día de pago: le toca pagar hoy. Sin cobro automático.
        if CHELA[1] not in taken:
            chela = self._customer(now - 40 * DAY, CHELA)
            self._note(now - 9 * DAY, chela, "Abarrotes", 28_000, owner)
            self._note(now - 3 * DAY, chela, "Refrescos", 9_500, employee)
            self._payday_today(now, chela)

        # 2. Tres notas y un abono.
        if BETO[1] not in taken:
            beto = self._customer(now - 30 * DAY, BETO)
            self._note(now - 20 * DAY, beto, "Abarrotes", 35_000, owner)
            self._note(now - 6 * DAY, beto, "Tortillas", 4_200, employee)
            fresh = self._note(now - 2 * HOUR, beto, "Leche", 6_500, employee)
            if self._simulate:
                self._pay(now - 12 * DAY, beto, 15_000, owner)
                # Un caso en «Por revisar»: un pago con monto distinto al del cobro.
                self._mismatched_payment(now - 3 * HOUR // 2, fresh)
            else:
                self._pending.append(
                    f"{BETO[0]}: cóbrale un abono de $1.00 con «Solo una parte» y págalo con CoDi."
                )

        # 3. Una nota, y la puso en duda desde su celular.
        if TONA[1] not in taken:
            tona = self._customer(now - 25 * DAY, TONA)
            doubted = self._note(now - 2 * DAY, tona, "Huevo", 6_000, employee)
            at_dispute = self._at(now - DAY)
            at_dispute.disputes.mark(self._reload(at_dispute, tona), doubted.id, "WRONG_AMOUNT")

        # 4. Una nota que se cerró como pagada por fuera.
        if MEMO[1] not in taken:
            memo = self._customer(now - 8 * DAY, MEMO)
            outside = self._note(now - 6 * DAY, memo, "Refrescos", 5_500, employee)
            self._at(now - 4 * DAY).customers.settle_outside(employee, outside.id)

        # 5. Al corriente y con comprobante: pagó todo hace un rato, sale en el corte de hoy.
        if PATY[1] not in taken:
            paty = self._customer(now - 10 * DAY, PATY)
            if self._simulate:
                self._note(now - 5 * DAY, paty, "Leche", 7_500, employee)
                self._pay(self._earlier_today(now), paty, 7_500, employee)
            else:
                self._note(now - 5 * DAY, paty, "Leche", REAL_PAYMENT_CENTS, employee)
                self._pending.append(
                    f"{PATY[0]}: cóbrale su nota de $1.00 y págala con CoDi; "
                    "queda al corriente y con comprobante."
                )

        # 6. Cerca de su límite de crédito: debe $450.00 de $500.00.
        if LALO[1] not in taken:
            lalo = self._customer(now - 50 * DAY, LALO)
            self._at(now - 45 * DAY).customers.set_credit_limit(owner, lalo.id, LALO_LIMIT_CENTS)
            self._note(now - 15 * DAY, lalo, "Abarrotes", 30_000, owner)
            self._note(now - 4 * DAY, lalo, "Refrescos", 15_000, employee)

        return SeedReport(
            customers=self._customers,
            debts=self._debts,
            payments=self._payments,
            skipped=skipped,
            pending=tuple(self._pending),
        )

    def _customer(self, moment: int, who: tuple[str, str]) -> Customer:
        self._customers += 1
        name, phone = who
        return self._at(moment).customers.register(name=name, phone=phone, consent=True)

    def _note(self, moment: int, customer: Customer, concept: str, cents: int, by: Actor) -> Debt:
        self._debts += 1
        return self._at(moment).customers.record_debt(
            by, customer_id=customer.id, concept=concept, amount_cents=cents
        )

    def _pay(self, moment: int, customer: Customer, cents: int, by: Actor) -> None:
        """Un cobro con código en el mostrador y su pago simulado un minuto después."""
        charging = self._at(moment)
        assert charging.charges is not None
        charge = charging.charges.create(
            by, customer_id=customer.id, amount_cents=cents, channel="QR"
        )
        paying = self._at(min(moment + 60, self._clock()))
        assert paying.simulate is not None
        paying.simulate.execute(charge.id)
        self._payments += 1

    def _mismatched_payment(self, moment: int, debt: Debt) -> None:
        earlier = self._at(moment)
        assert earlier.charges is not None and earlier.simulate is not None
        charge = earlier.charges.create(self._employee, debt_ids=[debt.id], channel="QR")
        earlier.simulate.execute(charge.id, amount_cents=charge.amount_cents - 200)
        earlier.charges.cancel(charge.id)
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
        """«Cada semana» en el día de hoy, fijado hace una semana: hoy le toca.
        El cobro automático queda apagado: un cliente ficticio no autorizó nada."""
        weekday = datetime.fromtimestamp(now, tz=self._zone).isoweekday()
        self._at(now - 7 * DAY).paydays.set_by_store(
            self._owner,
            customer.id,
            frequency="WEEKLY",
            day=weekday,
            auto_push=False,
            consent_confirmed=False,
        )

    @staticmethod
    def _reload(moment: SeedMoment, customer: Customer) -> Customer:
        return next(c for c in moment.customers.list() if c.id == customer.id)
