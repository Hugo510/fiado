"""Comprobantes: folio, búsqueda, corte por zona horaria y registro por partes."""

from zoneinfo import ZoneInfo

import pytest

from fiado.application.ports import InboxResult, PaymentSource, SettlementConflict
from fiado.application.receipts import Receipts
from fiado.application.summary import Summaries, business_zone
from fiado.domain.errors import NotFound, ValidationError
from fiado.domain.ids import id_floor, time_ordered_id
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.receipts import FOLIO_ALPHABET, new_folio, normalize_folio
from tests.fakes import DEFAULT_STORE, FAKE_NOW, Numbers
from tests.test_fiado_flow import EMPLOYEE, OWNER, World


def test_el_folio_son_ocho_caracteres_legibles_en_dos_grupos() -> None:
    picks = iter("7K2Q93XH")

    assert new_folio(lambda alphabet: next(picks)) == "F-7K2Q-93XH"
    assert not set("01ILO") & set(FOLIO_ALPHABET), "sin caracteres que se confunden"
    numbers = Numbers()
    assert len({numbers.folio() for _ in range(500)}) == 500


@pytest.mark.parametrize(
    "typed", ["F-7K2Q-93XH", "f-7k2q-93xh", "7K2Q93XH", " f 7k2q 93xh ", "F7K2Q93XH", "7k2q-93xh"]
)
def test_un_folio_tecleado_de_varias_formas_es_el_mismo(typed: str) -> None:
    assert normalize_folio(typed) == "F-7K2Q-93XH"


@pytest.mark.parametrize(
    "typed", ["", "F-7K2Q", "F-7K2Q-93XHH", "F-7K2Q-93X0", "F-7K2Q-93XI", None, 7]
)
def test_un_folio_incompleto_o_con_caracteres_ajenos_se_rechaza(typed: object) -> None:
    with pytest.raises(ValidationError) as error:
        normalize_folio(typed)
    assert error.value.code == "INVALID_FOLIO"


def test_los_identificadores_ordenan_por_su_momento() -> None:
    assert time_ordered_id(FAKE_NOW, "abc") == f"{FAKE_NOW:010x}abc"
    assert id_floor(FAKE_NOW) <= time_ordered_id(FAKE_NOW, "000") < id_floor(FAKE_NOW + 1)


def _paid(world: World, amount: int = 5_000):
    customer, debts = world.customer_with_debts(amount)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    [receipt] = [r for r in world.ledger.receipts.values() if r.customer_id == customer.id]
    return customer, receipt


def test_buscar_comprobante_por_folio_y_por_identificador(world: World) -> None:
    customer, receipt = _paid(world)
    receipts = Receipts(ledger=world.ledger)

    assert receipts.by_folio(receipt.folio.lower().replace("-", " ")) == receipt
    assert receipts.get(receipt.id) == receipt
    assert receipts.of_customer(customer.id).receipts == [receipt]
    for lookup in (lambda: receipts.by_folio("F-ZZZZ-ZZZZ"), lambda: receipts.get("nada")):
        with pytest.raises(NotFound) as error:
            lookup()
        assert error.value.code == "RECEIPT_NOT_FOUND" and "Puede ser falso" in str(error.value)
    with pytest.raises(NotFound):
        receipts.of_customer("no-existe")
    with pytest.raises(ValidationError):
        receipts.of_customer(customer.id, cursor="DEBT#x")


def test_lo_perdonado_no_cuenta_como_cobrado_ni_genera_comprobante(world: World) -> None:
    customer, debts = world.customer_with_debts(8_000)
    charge = world.charges.create(
        EMPLOYEE, customer_id=customer.id, amount_cents=3_000, channel="QR"
    )
    world.deliver(world.pey.pay(charge.pey_reference))

    world.customers.forgive_debt(OWNER, debts[0].id)

    day = Summaries(ledger=world.ledger, clock=lambda: world.now).day(OWNER)
    assert (day.collected_cents, day.collected_count, len(world.ledger.receipts)) == (3_000, 1, 1)
    assert day.outstanding_cents == 0


def test_el_dia_de_un_pago_es_el_dia_en_que_se_registro_en_la_zona_del_negocio(
    world: World,
) -> None:
    # 1_800_000_000 es 2027-01-15 08:00 UTC: las 02:00 en Ciudad de México y
    # las 00:00 en Tijuana. Un segundo antes, en Tijuana todavía es día 14.
    world.now = FAKE_NOW - 1
    _paid(world, 1_000)
    world.now = FAKE_NOW
    _paid(world, 2_000)

    mexico = Summaries(ledger=world.ledger, clock=lambda: world.now)
    tijuana = Summaries(
        ledger=world.ledger, clock=lambda: world.now, zone=ZoneInfo("America/Tijuana")
    )

    assert (mexico.day(OWNER).date, mexico.day(OWNER).collected_cents) == ("2027-01-15", 3_000)
    assert (tijuana.day(OWNER).date, tijuana.day(OWNER).collected_cents) == ("2027-01-15", 2_000)
    assert tijuana.day(OWNER, "2027-01-14").collected_cents == 1_000


def test_un_dia_con_cambio_de_horario_dura_lo_que_dura(world: World) -> None:
    """Con horario de verano un día no siempre tiene 24 horas: va de medianoche a medianoche."""
    zone = ZoneInfo("America/Tijuana")
    summaries = Summaries(ledger=world.ledger, clock=lambda: world.now, zone=zone)

    # 2027-03-14 es el día de 23 horas en Tijuana.
    assert summaries._midnight_span("2027-03-14") == 23 * 3600
    assert summaries._midnight_span("2027-03-15") == 24 * 3600


def test_zona_horaria_desconocida_no_arranca() -> None:
    assert business_zone(None).key == "America/Mexico_City"
    with pytest.raises(ValueError, match="Zona horaria desconocida"):
        business_zone("Marte/Olympus")


class _CrashingInbox:
    """Falla al escribir la segunda transacción, como si el proceso se cayera."""

    def __init__(self, inner) -> None:
        self.inner, self.calls, self.crash_on = inner, 0, 2

    def record(self, **kwargs) -> InboxResult:
        self.calls += 1
        if self.calls == self.crash_on:
            raise RuntimeError("caída simulada")
        return self.inner.record(**kwargs)


def test_si_el_proceso_se_cae_entre_dos_pagos_del_mismo_aviso_el_reintento_los_completa(
    world: World,
) -> None:
    customer, debts = world.customer_with_debts(5_000, 6_000)
    charge = world.charge(debts[:1], "LINK")
    world.pey.pay(charge.pey_reference)
    event = world.pey.pay(charge.pey_reference)
    healthy = world.recorder._inbox
    world.recorder._inbox = _CrashingInbox(healthy)

    with pytest.raises(RuntimeError):
        world.deliver(event, webhook_id="msg_ficticio_caida")
    assert world.balance(customer) == 6_000 and len(world.ledger.receipts) == 1

    world.recorder._inbox = healthy
    retried = world.deliver(event, webhook_id="msg_ficticio_caida")

    assert len(retried.recorded) == 1, "el primero ya estaba; el segundo entra ahora"
    assert world.balance(customer) == 1_000 and len(world.ledger.receipts) == 2
    again = world.deliver(event, webhook_id="msg_ficticio_caida")
    assert again.recorded == () and world.balance(customer) == 1_000


def test_tras_tres_conflictos_seguidos_el_pago_no_se_pierde_en_silencio(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)

    class _AlwaysConflict:
        def record(self, **_: object) -> InboxResult:
            raise SettlementConflict()

    world.recorder._inbox = _AlwaysConflict()
    payment = PaymentNotification(
        transaction_id="01TXCONFLICTOFICTICIA0001",
        channel=Channel.QR,
        amount_cents=5_000,
        pey_reference=charge.pey_reference,
        store_id=DEFAULT_STORE,
        charge_id=charge.id,
    )

    with pytest.raises(SettlementConflict):
        world.recorder.execute([payment], source=PaymentSource.RECONCILIATION)
    assert world.balance(customer) == 5_000
