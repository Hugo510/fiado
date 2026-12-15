"""Día de pago: fijarlo, el proceso que manda el cobro automático y «Hoy cobran».

El proceso lee solo el índice del día de pago: a quienes les toca hoy o
quedaron atrasados. Cada intento automático se cuenta con una escritura
condicional antes de llamar a pey, así dos ejecuciones simultáneas nunca
mandan dos solicitudes.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from enum import StrEnum
from zoneinfo import ZoneInfo

from fiado.application.charges import Charges
from fiado.application.ports import Ledger, PaymentGatewayError
from fiado.application.settings import Settings
from fiado.application.summary import business_zone
from fiado.domain.charges import Charge, ChargeStatus, customer_actor_id
from fiado.domain.customers import Customer
from fiado.domain.errors import Conflict, DomainError, NotFound, ValidationError
from fiado.domain.payday import (
    SYSTEM_ACTOR,
    PayRun,
    RunResult,
    TodayStatus,
    auto_push_skip,
    is_seed_phone,
    new_payday,
    today_status,
)
from fiado.domain.roles import Actor
from fiado.domain.settings import StoreSettings

RUN_BATCH = 200
"""Clientes del índice que revisa una ejecución. Lo que falte queda para la siguiente."""
RATE_LIMITED = 429


class _Outcome(StrEnum):
    SENT = "SENT"
    FAILED = "FAILED"
    SKIPPED = "SKIPPED"
    SEED_BLOCKED = "SEED_BLOCKED"
    RATE_LIMITED = "RATE_LIMITED"


@dataclass(frozen=True, slots=True)
class PaydayReport:
    """Lo que hizo una ejecución del proceso. Solo cuentas: sin nombres ni celulares."""

    date: str
    sent: int = 0
    failed: int = 0
    advanced: int = 0
    """Fechas pasadas que avanzaron sin enviar nada."""
    skipped: int = 0
    seed_blocked: int = 0
    """Solicitudes que tocaban y no salieron: el celular es del rango de la siembra."""
    rate_limited: bool = False
    """pey respondió con límite de llamadas: se detuvo sin gastar el intento."""
    more: bool = False
    """Quedaron clientes sin revisar para la siguiente ejecución."""


@dataclass(frozen=True, slots=True)
class TodayEntry:
    customer: Customer
    status: TodayStatus
    scheduled_hour: int | None
    """Hora del siguiente intento automático, si queda alguno."""
    charge: Charge | None
    """El cobro de día de pago en curso, si lo hay."""
    attempts: int = 0
    """Solicitudes automáticas que ya salieron hoy: la segunda es el «segundo cobro»."""
    sent_at: int | None = None
    """Cuándo salió su último cobro de hoy, automático o mandado a mano."""
    paid_at: int | None = None
    """Cuándo pagó hoy."""


@dataclass(frozen=True, slots=True)
class TodayList:
    date: str
    entries: Sequence[TodayEntry]


@dataclass(frozen=True, slots=True)
class _Moment:
    now: int
    today: date
    local_time: time
    settings: StoreSettings
    zone: ZoneInfo

    @property
    def day(self) -> str:
        return self.today.isoformat()


class Paydays:
    def __init__(
        self,
        *,
        ledger: Ledger,
        charges: Callable[[], Charges],
        settings: Settings,
        clock: Callable[[], int],
    ) -> None:
        self._ledger = ledger
        self._charges = charges
        self._settings = settings
        self._clock = clock

    # --- Fijar o quitar ---------------------------------------------------------------

    def set_by_store(
        self,
        actor: Actor,
        customer_id: str,
        *,
        frequency: object,
        day: object = None,
        auto_push: object = None,
        consent_confirmed: object = False,
    ) -> Customer:
        """La tienda fija o quita el día de pago. Encender el cobro automático exige
        que confirme «El cliente me lo autorizó»."""
        return self._set(
            customer_id,
            by=actor.user_id,
            frequency=frequency,
            day=day,
            auto_push=auto_push,
            consent=consent_confirmed is True,
        )

    def set_by_customer(
        self, customer_id: str, *, frequency: object, day: object = None, auto_push: object = None
    ) -> Customer:
        """El cliente fija el suyo desde Mi cuenta. Encenderlo él mismo es su consentimiento."""
        return self._set(
            customer_id,
            by=customer_actor_id(customer_id),
            frequency=frequency,
            day=day,
            auto_push=auto_push,
            consent=True,
        )

    def _set(
        self,
        customer_id: str,
        *,
        by: str,
        frequency: object,
        day: object,
        auto_push: object,
        consent: bool,
    ) -> Customer:
        customer = self._customer(customer_id)
        if auto_push is not None and not isinstance(auto_push, bool):
            raise ValidationError(
                "Indica si el cobro automático queda encendido o apagado.", "INVALID_AUTO_PUSH"
            )
        moment = self._moment()
        if frequency is None:
            # Sin día de pago no hay cobro automático.
            return self._ledger.set_payday(
                customer.id,
                payday=None,
                next_due_date=None,
                by=by,
                at=moment.now,
                auto_push=False,
                consent_by=None,
            )
        payday = new_payday(frequency, day)
        wants_auto = customer.auto_push if auto_push is None else auto_push
        turning_on = wants_auto and not customer.auto_push
        if turning_on and not consent:
            raise ValidationError(
                "Confirma que el cliente autorizó el cobro automático a su celular.",
                "AUTO_PUSH_CONSENT_REQUIRED",
            )
        # Un día fijado hoy empieza en la siguiente fecha; si no cambió, conserva la suya.
        unchanged = customer.payday == payday and customer.next_due_date
        next_due = customer.next_due_date if unchanged else payday.after(moment.today).isoformat()
        return self._ledger.set_payday(
            customer.id,
            payday=payday,
            next_due_date=next_due,
            by=by,
            at=moment.now,
            auto_push=wants_auto,
            consent_by=by if turning_on else None,
        )

    # --- El proceso programado --------------------------------------------------------

    def run(self, *, batch: int = RUN_BATCH) -> PaydayReport:
        """Una ejecución: avanza fechas pasadas y manda las solicitudes que tocan ahora."""
        moment = self._moment()
        due = self._ledger.list_paydays(until=moment.day, limit=batch)
        sent = failed = advanced = skipped = seed_blocked = 0
        rate_limited = False
        for customer in due:
            if customer.payday is None or customer.next_due_date is None:
                continue
            if customer.next_due_date < moment.day:
                # El proceso estuvo caído o ya pasó su día: avanza sin enviar nada.
                self._ledger.advance_payday(
                    customer.id,
                    from_date=customer.next_due_date,
                    to_date=customer.payday.on_or_after(moment.today).isoformat(),
                )
                advanced += 1
                continue
            outcome = self._attempt(customer, moment)
            if outcome is _Outcome.RATE_LIMITED:
                # Límite de llamadas de pey: continúa la siguiente ejecución.
                rate_limited = True
                break
            sent += outcome is _Outcome.SENT
            failed += outcome is _Outcome.FAILED
            skipped += outcome is _Outcome.SKIPPED
            seed_blocked += outcome is _Outcome.SEED_BLOCKED
        return PaydayReport(
            date=moment.day,
            sent=sent,
            failed=failed,
            advanced=advanced,
            skipped=skipped,
            seed_blocked=seed_blocked,
            rate_limited=rate_limited,
            more=len(due) >= batch,
        )

    def _attempt(self, customer: Customer, moment: _Moment) -> _Outcome:
        """Manda la solicitud automática de un cliente, si en este momento le toca."""
        # Lo que no cuesta lecturas va primero: la mayoría del día no hay nada que hacer.
        cheap = auto_push_skip(
            auto_push=customer.auto_push,
            available_cents=max(customer.available_cents, 1),
            run=PayRun(customer.id, moment.day),
            paid_today=False,
            charge_pending=False,
            local_time=moment.local_time,
            hours=moment.settings.payday_hours,
        )
        if cheap is not None:
            return _Outcome.SKIPPED
        if is_seed_phone(customer.phone):
            # Candado: a un celular ficticio de la siembra no se le manda nada, aunque
            # alguien le haya encendido el cobro automático. Ni se cuenta el intento.
            return _Outcome.SEED_BLOCKED
        run, paid_at, pending = self._state(customer, moment)
        if pending is None:
            # Su cobro anterior pudo vencer recién: lo disponible se vuelve a leer.
            customer = self._ledger.get_customer(customer.id) or customer
        skip = auto_push_skip(
            auto_push=customer.auto_push,
            available_cents=customer.available_cents,
            run=run,
            paid_today=paid_at is not None,
            charge_pending=pending is not None,
            local_time=moment.local_time,
            hours=moment.settings.payday_hours,
        )
        if skip is not None:
            return _Outcome.SKIPPED
        try:
            self._ledger.claim_auto_attempt(
                customer.id, moment.day, attempts_before=run.attempts, at=moment.now
            )
        except Conflict:
            return _Outcome.SKIPPED  # otra ejecución simultánea ya lo tomó
        try:
            charge = self._charges().create_for_payday(
                customer.id,
                created_by=SYSTEM_ACTOR,
                validity_seconds=moment.settings.payday_push_validity_seconds,
            )
        except PaymentGatewayError as error:
            if getattr(error, "status", None) == RATE_LIMITED:
                self._ledger.release_auto_attempt(customer.id, moment.day, at=moment.now)
                return _Outcome.RATE_LIMITED
            self._ledger.record_pay_run(
                customer.id, moment.day, charge_id=None, result=RunResult.FAILED, at=moment.now
            )
            return _Outcome.FAILED
        except DomainError:
            # Lo disponible cambió en este instante: el intento no se gastó.
            self._ledger.release_auto_attempt(customer.id, moment.day, at=moment.now)
            return _Outcome.SKIPPED
        self._ledger.record_pay_run(
            customer.id, moment.day, charge_id=charge.id, result=RunResult.SENT, at=moment.now
        )
        return _Outcome.SENT

    # --- «Hoy cobran» y mandar ahora ---------------------------------------------------

    def today(self) -> TodayList:
        """A quién le toca hoy y tiene saldo, con lo que pasó con su cobro."""
        moment = self._moment()
        entries: list[TodayEntry] = []
        for customer in self._ledger.list_paydays(until=moment.day, limit=RUN_BATCH):
            if not self._due_today(customer, moment):
                continue
            run, paid_at, pending = self._state(customer, moment)
            # Sin saldo no aparece, salvo quien ya pagó hoy: el tendero quiere verlo.
            if customer.balance_cents <= 0 and paid_at is None:
                continue
            status = today_status(
                auto_push=customer.auto_push,
                run=run,
                paid_today=paid_at is not None,
                charge_pending=pending is not None,
            )
            scheduled = (
                moment.settings.payday_hours.of_attempt(run.attempts)
                if status is TodayStatus.SCHEDULED
                else None
            )
            sent_at = pending.created_at if pending else run.updated_at
            entries.append(
                TodayEntry(
                    customer,
                    status,
                    scheduled,
                    pending,
                    attempts=run.attempts,
                    sent_at=sent_at if run.last_charge_id else None,
                    paid_at=paid_at,
                )
            )
        entries.sort(key=lambda entry: entry.customer.name.casefold())
        return TodayList(moment.day, entries)

    def push_now(self, actor: Actor, customer_id: str) -> Charge:
        """«Mandar el cobro ahora»: lo decide la tienda y no cuenta como intento automático."""
        customer = self._customer(customer_id)
        moment = self._moment()
        if not self._due_today(customer, moment):
            raise Conflict("Hoy no es el día de pago de este cliente.", "NOT_DUE_TODAY")
        _, _, pending = self._state(customer, moment)
        if pending is not None:
            return pending
        charge = self._charges().create_for_payday(customer.id, created_by=actor.user_id)
        self._ledger.record_pay_run(
            customer.id, moment.day, charge_id=charge.id, result=RunResult.SENT, at=moment.now
        )
        return charge

    # --- Apoyos -------------------------------------------------------------------------

    @staticmethod
    def _due_today(customer: Customer, moment: _Moment) -> bool:
        if customer.payday is None or customer.next_due_date is None:
            return False
        if customer.next_due_date == moment.day:
            return True
        # Atrasado que el proceso aún no avanza, y que hoy vuelve a tocarle.
        return customer.next_due_date < moment.day and customer.payday.falls_on(moment.today)

    def _state(
        self, customer: Customer, moment: _Moment
    ) -> tuple[PayRun, int | None, Charge | None]:
        """Su corrida de hoy, a qué hora pagó hoy (si pagó) y su cobro de día de pago en curso."""
        run = self._ledger.get_pay_run(customer.id, moment.day) or PayRun(customer.id, moment.day)
        page = self._ledger.list_customer_receipts(customer.id, limit=1)
        paid_at = None
        if page.receipts:
            issued_at = page.receipts[0].issued_at
            if datetime.fromtimestamp(issued_at, tz=moment.zone).date() == moment.today:
                paid_at = issued_at
        pending = None
        if run.last_charge_id:
            try:
                charge = self._charges().get(run.last_charge_id)  # lo vence si ya tocaba
            except NotFound:
                charge = None
            if charge is not None and charge.status is ChargeStatus.PENDING:
                pending = charge
        return run, paid_at, pending

    def _moment(self) -> _Moment:
        now = self._clock()
        settings = self._settings.current()
        zone = business_zone(settings.timezone)
        local = datetime.fromtimestamp(now, tz=zone)
        return _Moment(now, local.date(), local.time().replace(tzinfo=None), settings, zone)

    def _customer(self, customer_id: object) -> Customer:
        customer = self._ledger.get_customer(customer_id) if isinstance(customer_id, str) else None
        if customer is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        return customer
