"""Día de pago: fechas, horario de silencio, intentos y «Hoy cobran».

Todo en memoria, con el simulador de pey y un reloj que la prueba mueve.
"""

from datetime import date, datetime, time
from zoneinfo import ZoneInfo

import pytest

from fiado.application.paydays import Paydays
from fiado.domain.charges import PAYMENT_GRACE_SECONDS, ChargeOrigin, ChargeStatus
from fiado.domain.customers import ExamplePhonePush, is_seed_phone
from fiado.domain.errors import Conflict, ValidationError
from fiado.domain.payday import (
    Frequency,
    Payday,
    PaydayHours,
    PayRun,
    RunResult,
    Skip,
    TodayStatus,
    auto_push_skip,
    decode_payday,
    in_quiet_hours,
    new_payday,
    require_payday_hours,
)
from fiado.domain.payments import Channel
from fiado.infrastructure.pey_simulator import CALL_LIMIT, PUSH_REJECTED
from tests.test_fiado_flow import EMPLOYEE, OWNER
from tests.test_public_account import Shop

ZONE = ZoneInfo("America/Mexico_City")
FRIDAY = date(2026, 12, 11)
assert FRIDAY.isoweekday() == 5


class Town(Shop):
    """El negocio en memoria más el día de pago y un reloj en hora local."""

    def __init__(self, world) -> None:
        super().__init__(world)
        self.paydays = Paydays(
            ledger=self.ledger,
            charges=lambda: world.charges,
            settings=self.settings,
            clock=lambda: world.now,
        )

    def at(self, day: date, hour: int, minute: int = 0) -> None:
        self.world.now = int(datetime.combine(day, time(hour, minute), tzinfo=ZONE).timestamp())

    def fridays(self, customer, *, auto: bool = True) -> None:
        """Fija «los viernes» el jueves anterior, con el cobro automático autorizado."""
        self.at(date(2026, 12, 10), 12)
        self.paydays.set_by_store(
            EMPLOYEE,
            customer.id,
            frequency="WEEKLY",
            day=5,
            auto_push=auto,
            consent_confirmed=auto,
        )

    def pushes(self, customer) -> list:
        return [
            c
            for c in self.ledger.charges.values()
            if c.customer_id == customer.id and c.origin is ChargeOrigin.PAYDAY
        ]

    def pay(self, charge) -> None:
        self.world.deliver(self.world.pey.pay(charge.pey_reference))


@pytest.fixture
def town(world) -> Town:
    return Town(world)


# --- Fechas ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("payday", "after", "expected"),
    [
        (Payday(Frequency.WEEKLY, 5), date(2026, 12, 7), date(2026, 12, 11)),
        # Fijado hoy, empieza en la siguiente fecha.
        (Payday(Frequency.WEEKLY, 5), date(2026, 12, 11), date(2026, 12, 18)),
        (Payday(Frequency.BIWEEKLY), date(2026, 12, 7), date(2026, 12, 15)),
        (Payday(Frequency.BIWEEKLY), date(2026, 12, 15), date(2026, 12, 31)),
        (Payday(Frequency.BIWEEKLY), date(2027, 2, 15), date(2027, 2, 28)),
        (Payday(Frequency.BIWEEKLY), date(2028, 2, 15), date(2028, 2, 29)),
        (Payday(Frequency.MONTHLY, 28), date(2026, 12, 28), date(2027, 1, 28)),
        (Payday(Frequency.MONTHLY, 1), date(2026, 12, 7), date(2027, 1, 1)),
        (Payday(Frequency.MONTHLY), date(2027, 1, 31), date(2027, 2, 28)),
        (Payday(Frequency.MONTHLY), date(2026, 12, 7), date(2026, 12, 31)),
    ],
)
def test_siguiente_fecha_de_pago(payday: Payday, after: date, expected: date) -> None:
    assert payday.after(after) == expected
    assert payday.on_or_after(expected) == expected
    assert decode_payday(payday.encode()) == payday


@pytest.mark.parametrize(
    ("frequency", "day", "encoded"),
    [
        ("weekly", 5, "WEEKLY:5"),
        ("BIWEEKLY", None, "BIWEEKLY"),
        ("MONTHLY", 28, "MONTHLY:28"),
        ("MONTHLY", "last", "MONTHLY:LAST"),
    ],
)
def test_dias_de_pago_validos(frequency, day, encoded: str) -> None:
    assert new_payday(frequency, day).encode() == encoded


@pytest.mark.parametrize(
    ("frequency", "day"),
    [
        ("DAILY", 1),
        ("WEEKLY", 0),
        ("WEEKLY", 8),
        ("WEEKLY", None),
        ("WEEKLY", "5"),
        ("WEEKLY", True),
        ("BIWEEKLY", 15),
        ("MONTHLY", 29),
        ("MONTHLY", 31),
        ("MONTHLY", None),
    ],
)
def test_dias_de_pago_invalidos(frequency, day) -> None:
    with pytest.raises(ValidationError) as caught:
        new_payday(frequency, day)
    assert caught.value.code == "INVALID_PAYDAY"


def test_horario_de_silencio_y_horas_configurables() -> None:
    assert [in_quiet_hours(time(h, m)) for h, m in ((20, 59), (21, 0), (7, 59), (8, 0))] == [
        False,
        True,
        True,
        False,
    ]
    assert require_payday_hours(10, 18) == PaydayHours(10, 18)
    for first, retry in ((7, 18), (10, 21), (18, 10), (10, 10), ("10", 18), (10, 24)):
        with pytest.raises(ValidationError) as caught:
            require_payday_hours(first, retry)
        assert caught.value.code == "INVALID_PAYDAY_HOURS"


def test_por_que_no_sale_la_solicitud() -> None:
    def skip(**changes):
        facts = {
            "auto_push": True,
            "available_cents": 5_000,
            "run": PayRun("c", "2026-12-11"),
            "paid_today": False,
            "charge_pending": False,
            "local_time": time(10, 0),
            "hours": PaydayHours(),
        } | changes
        return auto_push_skip(**facts)

    assert skip() is None
    assert skip(auto_push=False) is Skip.NO_CONSENT
    assert skip(available_cents=0) is Skip.NOTHING_AVAILABLE
    assert skip(paid_today=True) is Skip.PAID_TODAY
    assert skip(charge_pending=True) is Skip.CHARGE_PENDING
    assert skip(local_time=time(9, 59)) is Skip.TOO_EARLY
    assert skip(local_time=time(21, 0)) is Skip.QUIET_HOURS
    one = PayRun("c", "2026-12-11", attempts=1)
    assert skip(run=one, local_time=time(17, 59)) is Skip.TOO_EARLY
    assert skip(run=one, local_time=time(18, 0)) is None
    assert skip(run=PayRun("c", "d", attempts=2), local_time=time(20, 0)) is Skip.ATTEMPTS_SPENT
    failed = PayRun("c", "d", attempts=1, result=RunResult.FAILED)
    assert skip(run=failed, local_time=time(18, 0)) is Skip.FAILED_TODAY


# --- Fijar y quitar --------------------------------------------------------------------


def test_fijado_hoy_empieza_en_la_siguiente_fecha_y_guarda_quien(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.at(FRIDAY, 9)

    saved = town.paydays.set_by_store(EMPLOYEE, lupita.id, frequency="WEEKLY", day=5)

    assert saved.payday == Payday(Frequency.WEEKLY, 5)
    assert saved.next_due_date == "2026-12-18"
    assert (saved.payday_set_by, saved.payday_set_at) == (EMPLOYEE.user_id, town.world.now)
    assert saved.auto_push is False and saved.auto_push_consent_at is None
    # Volver a guardar lo mismo no recorre la fecha.
    town.at(date(2026, 12, 18), 9)
    again = town.paydays.set_by_store(EMPLOYEE, lupita.id, frequency="WEEKLY", day=5)
    assert again.next_due_date == "2026-12-18"


def test_el_cobro_automatico_exige_consentimiento_y_queda_registrado(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.at(date(2026, 12, 10), 12)

    with pytest.raises(ValidationError) as caught:
        town.paydays.set_by_store(EMPLOYEE, lupita.id, frequency="WEEKLY", day=5, auto_push=True)
    assert caught.value.code == "AUTO_PUSH_CONSENT_REQUIRED"
    assert town.ledger.customers[lupita.id].payday is None

    by_store = town.paydays.set_by_store(
        EMPLOYEE, lupita.id, frequency="WEEKLY", day=5, auto_push=True, consent_confirmed=True
    )
    assert (by_store.auto_push, by_store.auto_push_consent_by) == (True, EMPLOYEE.user_id)
    assert by_store.auto_push_consent_at == town.world.now

    # El cliente lo apaga cuando quiera, y al encenderlo él mismo consiente.
    off = town.paydays.set_by_customer(lupita.id, frequency="WEEKLY", day=5, auto_push=False)
    assert off.auto_push is False and off.payday_set_by == f"customer:{lupita.id}"
    town.world.now += 60
    on = town.paydays.set_by_customer(lupita.id, frequency="WEEKLY", day=5, auto_push=True)
    assert (on.auto_push, on.auto_push_consent_by) == (True, f"customer:{lupita.id}")
    assert on.auto_push_consent_at == town.world.now

    removed = town.paydays.set_by_customer(lupita.id, frequency=None)
    assert (removed.payday, removed.next_due_date, removed.auto_push) == (None, None, False)
    with pytest.raises(ValidationError):
        town.paydays.set_by_customer(lupita.id, frequency="WEEKLY", day=5, auto_push="sí")


# --- El proceso ------------------------------------------------------------------------


def test_recorrido_d_dos_intentos_y_ninguno_mas(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 8_000, 12_000)
    town.fridays(lupita)

    town.at(FRIDAY, 9, 45)
    assert town.paydays.run().sent == 0, "antes de la hora configurada"
    town.at(FRIDAY, 10, 0)
    report = town.paydays.run()
    assert (report.date, report.sent, report.failed) == ("2026-12-11", 1, 0)
    [first] = town.pushes(lupita)
    assert (first.amount_cents, first.channel, first.created_by) == (
        20_000,
        Channel.PUSH,
        "system:payday",
    )
    assert first.valid_until - first.created_at == 600

    # Cada 15 minutos vuelve a correr: no sale otra mientras no toque.
    for hour, minute in ((10, 5), (10, 15), (12, 0), (17, 45)):
        town.at(FRIDAY, hour, minute)
        assert town.paydays.run().sent == 0
    assert town.ledger.charges[first.id].status is ChargeStatus.EXPIRED

    town.at(FRIDAY, 18, 0)
    assert town.paydays.run().sent == 1
    assert len(town.pushes(lupita)) == 2
    for hour in (18, 19, 20):
        town.at(FRIDAY, hour, 30)
        assert town.paydays.run().sent == 0
    assert len(town.pushes(lupita)) == 2, "máximo 2 solicitudes por día de pago"
    assert town.ledger.pay_runs[(lupita.id, "2026-12-11")].attempts == 2

    # Al día siguiente la fecha avanza al próximo viernes, sin enviar nada.
    town.at(date(2026, 12, 12), 10)
    report = town.paydays.run()
    assert (report.advanced, report.sent) == (1, 0)
    assert town.ledger.customers[lupita.id].next_due_date == "2026-12-18"
    town.at(date(2026, 12, 18), 10)
    assert town.paydays.run().sent == 1


def test_si_paga_el_primero_no_hay_segundo(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    chuy = town.customer("Chuy Inventado", "5555550199", 9_000)
    town.fridays(lupita)
    town.fridays(chuy)
    town.at(FRIDAY, 10)
    assert town.paydays.run().sent == 2
    [push] = town.pushes(lupita)

    town.pay(push)

    receipt = next(r for r in town.ledger.receipts.values() if r.charge_id == push.id)
    assert receipt.origin is ChargeOrigin.PAYDAY
    [event] = town.ledger.list_events(after="")
    assert (event.type, event.origin) == ("CHARGE_PAID", "PAYDAY")
    town.at(FRIDAY, 18)
    assert town.paydays.run().sent == 1, "solo a quien no pagó"
    assert len(town.pushes(lupita)) == 1 and len(town.pushes(chuy)) == 2


def test_un_abono_en_mostrador_ese_dia_tambien_cuenta_como_pago(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita)
    town.at(FRIDAY, 9)
    town.pay_part(lupita, 5_000)

    town.at(FRIDAY, 10)
    assert town.paydays.run().sent == 0
    assert town.paydays.today().entries[0].status is TodayStatus.PAID


def test_nunca_sin_consentimiento_ni_sin_saldo(town: Town) -> None:
    sin_permiso = town.customer("Lupita Ficticia", "5555550101", 20_000)
    sin_saldo = town.customer("Chuy Inventado", "5555550199")
    town.fridays(sin_permiso, auto=False)
    town.fridays(sin_saldo)

    for hour in (10, 18):
        town.at(FRIDAY, hour)
        assert town.paydays.run().sent == 0

    assert town.pushes(sin_permiso) == [] and town.pushes(sin_saldo) == []
    assert town.ledger.pay_runs == {}


def test_candado_nunca_sale_a_un_celular_de_la_siembra(town: Town) -> None:
    """Aunque alguien le encienda el cobro automático a un cliente ficticio de la
    siembra (55 0000 01xx), el proceso no le manda nada y lo deja contado."""
    assert is_seed_phone("5500000101") and is_seed_phone("5500000199")
    assert not is_seed_phone("5500000201") and not is_seed_phone("5555550101")
    sembrada = town.customer("Chela Robles", "5500000101", 20_000)
    real = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(sembrada)
    town.fridays(real)

    for hour, attempts in ((10, 1), (18, 2)):
        town.at(FRIDAY, hour)
        report = town.paydays.run()
        assert (report.sent, report.failed, report.seed_blocked) == (1, 0, 1)
        assert len(town.pushes(real)) == attempts

    assert town.pushes(sembrada) == []
    # Ni cobro, ni intento gastado, ni dinero apartado: como si no le tocara.
    assert {customer_id for customer_id, _ in town.ledger.pay_runs} == {real.id}
    assert town.ledger.customers[sembrada.id].reserved_cents == 0
    # Antes de su hora no le tocaba todavía: no hay nada que bloquear.
    town.at(date(2026, 12, 18), 9)
    assert town.paydays.run().advanced == 2
    assert town.paydays.run().seed_blocked == 0


def test_candado_ningun_camino_manda_una_solicitud_a_un_celular_de_la_siembra(
    town: Town,
) -> None:
    """Mostrador (por cantidad y por notas), «Mandar el cobro ahora» y Mi cuenta: a un
    cliente de ejemplo no le sale la solicitud al celular. El código y el link, sí."""
    chela = town.customer("Chela Robles", "5500000101", 20_000, 5_000)
    town.fridays(chela, auto=False)
    town.at(FRIDAY, 12)
    charges = town.world.charges
    [first, _] = town.ledger.list_open_debts(chela.id)
    asked: list[str] = []
    town.world.pey.create_push = lambda **_: asked.append("push")  # type: ignore[method-assign]

    attempts = [
        lambda: charges.create(EMPLOYEE, customer_id=chela.id, amount_cents=5_000, channel="PUSH"),
        lambda: charges.create(OWNER, debt_ids=[first.id], channel="PUSH"),
        lambda: town.paydays.push_now(OWNER, chela.id),
        lambda: charges.create_for_customer(chela.id, channel="PUSH", everything=True),
        lambda: charges.create_for_customer(chela.id, channel="PUSH", amount_cents=5_000),
    ]
    for attempt in attempts:
        with pytest.raises(ExamplePhonePush) as error:
            attempt()
        assert error.value.code == "EXAMPLE_PHONE"
        assert "cliente de ejemplo con número ficticio" in str(error.value)

    # Ni se llamó a pey, ni quedó cobro, ni dinero apartado, ni corrida del día de pago.
    assert asked == [] and town.ledger.charges == {}
    assert town.ledger.customers[chela.id].reserved_cents == 0
    assert town.ledger.pay_runs == {}

    # El cobro con código y el link no cambian.
    qr = charges.create(EMPLOYEE, customer_id=chela.id, amount_cents=5_000, channel="QR")
    link = charges.create(OWNER, customer_id=chela.id, amount_cents=5_000, channel="LINK")
    assert (qr.status, link.status) == (ChargeStatus.PENDING, ChargeStatus.PENDING)
    # Y a un celular fuera del rango la solicitud sale como siempre.
    del town.world.pey.create_push
    lupita = town.customer("Lupita Ficticia", "5555550101", 8_000)
    push = charges.create(EMPLOYEE, customer_id=lupita.id, amount_cents=8_000, channel="PUSH")
    assert push.channel is Channel.PUSH and push.status is ChargeStatus.PENDING


def test_nunca_en_horario_de_silencio(town: Town) -> None:
    from tests.test_fiado_flow import OWNER as owner

    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita)
    town.settings.update(
        owner,
        public_account_enabled=None,
        min_partial_cents=None,
        payday_hour=8,
        payday_retry_hour=20,
    )

    for hour, minute in ((0, 30), (7, 59)):
        town.at(FRIDAY, hour, minute)
        assert town.paydays.run().sent == 0
    town.at(FRIDAY, 8, 0)
    assert town.paydays.run().sent == 1
    # El proceso estuvo caído por la tarde: a las 21:00 ya no manda el segundo.
    for hour, minute in ((21, 0), (23, 45)):
        town.at(FRIDAY, hour, minute)
        assert town.paydays.run().sent == 0
    assert len(town.pushes(lupita)) == 1


def test_dos_ejecuciones_simultaneas_mandan_una_sola_solicitud(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita)
    town.at(FRIDAY, 10)
    # La otra ejecución ya contó el intento entre nuestra lectura y nuestra escritura.
    claim = town.ledger.claim_auto_attempt

    def raced(customer_id, due_date, *, attempts_before, at):
        claim(customer_id, due_date, attempts_before=attempts_before, at=at)
        claim(customer_id, due_date, attempts_before=attempts_before, at=at)

    town.ledger.claim_auto_attempt = raced

    report = town.paydays.run()

    assert (report.sent, report.skipped) == (0, 1)
    assert town.pushes(lupita) == []
    assert town.ledger.pay_runs[(lupita.id, "2026-12-11")].attempts == 1


def test_limite_de_llamadas_de_pey_detiene_sin_gastar_el_intento(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    chuy = town.customer("Chuy Inventado", "5555550199", 9_000)
    town.fridays(lupita)
    town.fridays(chuy)
    town.at(FRIDAY, 10)
    town.world.pey.arm(CALL_LIMIT)

    report = town.paydays.run()

    assert (report.rate_limited, report.sent, report.failed) == (True, 0, 0)
    assert all(run.attempts == 0 for run in town.ledger.pay_runs.values())
    assert town.ledger.customers[lupita.id].reserved_cents == 0
    # La siguiente ejecución continúa, y cada quien conserva sus dos intentos.
    town.at(FRIDAY, 10, 15)
    assert town.paydays.run().sent == 2
    town.at(FRIDAY, 18)
    assert town.paydays.run().sent == 2


def test_si_pey_rechaza_a_un_cliente_no_se_reintenta_ese_dia(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita)
    town.at(FRIDAY, 10)
    town.world.pey.arm(PUSH_REJECTED)

    report = town.paydays.run()

    assert (report.sent, report.failed) == (0, 1)
    assert town.ledger.customers[lupita.id].reserved_cents == 0
    assert town.paydays.today().entries[0].status is TodayStatus.FAILED
    town.at(FRIDAY, 18)
    assert town.paydays.run().sent == 0
    # El siguiente viernes vuelve a intentarlo.
    town.at(date(2026, 12, 18), 10)
    assert town.paydays.run().advanced == 1
    assert town.paydays.run().sent == 1


def test_si_el_proceso_estuvo_caido_las_fechas_pasadas_avanzan_sin_enviar(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita)

    town.at(date(2026, 12, 23), 10)  # miércoles, dos viernes después
    report = town.paydays.run()

    assert (report.advanced, report.sent) == (1, 0)
    assert town.pushes(lupita) == []
    assert town.ledger.customers[lupita.id].next_due_date == "2026-12-25"


def test_procesa_por_lotes_y_avisa_que_quedo_pendiente(town: Town) -> None:
    for n in range(3):
        town.fridays(town.customer(f"Cliente {n}", f"555555010{n}", 5_000))
    town.at(FRIDAY, 10)

    report = town.paydays.run(batch=2)

    assert (report.sent, report.more) == (2, True)


# --- «Hoy cobran» y mandar ahora ---------------------------------------------------------


def test_hoy_cobran_muestra_a_quien_le_toca_con_saldo_y_su_estado(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    manual = town.customer("Chuy Inventado", "5555550199", 9_000)
    sin_saldo = town.customer("Sin Saldo", "5555550188")
    otro_dia = town.customer("Otro Día", "5555550177", 4_000)
    town.fridays(lupita)
    town.fridays(manual, auto=False)
    town.fridays(sin_saldo)
    town.paydays.set_by_store(EMPLOYEE, otro_dia.id, frequency="WEEKLY", day=6)

    town.at(FRIDAY, 9)
    today = town.paydays.today()
    assert today.date == "2026-12-11"
    assert [(e.customer.name, e.status, e.scheduled_hour) for e in today.entries] == [
        ("Chuy Inventado", TodayStatus.NO_AUTO, None),
        ("Lupita Ficticia", TodayStatus.SCHEDULED, 10),
    ]

    town.at(FRIDAY, 10)
    town.paydays.run()
    sent = town.paydays.today().entries[1]
    assert sent.status is TodayStatus.SENT and sent.charge.amount_cents == 20_000
    assert (sent.attempts, sent.sent_at, sent.paid_at) == (1, sent.charge.created_at, None)

    town.at(FRIDAY, 11)
    waiting = town.paydays.today().entries[1]
    assert (waiting.status, waiting.scheduled_hour) == (TodayStatus.SCHEDULED, 18)

    town.at(FRIDAY, 18)
    town.paydays.run()
    town.at(FRIDAY, 19)
    assert town.paydays.today().entries[1].status is TodayStatus.NOT_PAID


def test_mandar_el_cobro_ahora_no_cuenta_como_intento_automatico(town: Town) -> None:
    lupita = town.customer("Lupita Ficticia", "5555550101", 20_000)
    town.fridays(lupita, auto=False)

    town.at(date(2026, 12, 10), 13)
    with pytest.raises(Conflict) as caught:
        town.paydays.push_now(EMPLOYEE, lupita.id)
    assert caught.value.code == "NOT_DUE_TODAY"

    town.at(FRIDAY, 9)
    charge = town.paydays.push_now(EMPLOYEE, lupita.id)
    assert (charge.origin, charge.created_by) == (ChargeOrigin.PAYDAY, EMPLOYEE.user_id)
    assert town.paydays.push_now(OWNER, lupita.id).id == charge.id, "ya hay uno en curso"
    run = town.ledger.pay_runs[(lupita.id, "2026-12-11")]
    assert (run.attempts, run.last_charge_id) == (0, charge.id)
    assert town.paydays.today().entries[0].status is TodayStatus.SENT

    town.world.now = charge.valid_until + PAYMENT_GRACE_SECONDS + 1
    assert town.paydays.today().entries[0].status is TodayStatus.NOT_PAID
    again = town.paydays.push_now(EMPLOYEE, lupita.id)
    assert again.id != charge.id
    town.pay(again)
    paid = town.paydays.today().entries[0]
    assert paid.status is TodayStatus.PAID
    assert (paid.attempts, paid.paid_at) == (0, town.world.now)
