"""Un pago nunca se pierde: si aplicarlo choca en todos los intentos, se guarda
sin tocar notas y espera en «Por revisar» a que el dueño reintente aplicarlo.

El invariante de saldos se comprueba al terminar cada caso (fixture `world`).
"""

import pytest

from fiado.application.ports import ExceptionStatus, SettlementConflict
from fiado.application.receive_pey_webhook import WebhookStatus
from fiado.application.record_payments import MAX_ATTEMPTS
from fiado.domain.charges import ChargeStatus
from fiado.domain.debts import DebtStatus
from fiado.domain.errors import Conflict, Forbidden
from fiado.domain.settlement import ExceptionReason
from tests.fakes import InMemoryPaymentInbox
from tests.test_fiado_flow import EMPLOYEE, OWNER, World


class AlwaysConflictingInbox(InMemoryPaymentInbox):
    """Un inbox falso que choca siempre que un pago intenta saldar algo."""

    def __init__(self, ledger) -> None:
        super().__init__(ledger)
        self.conflicting = True
        self.settle_attempts = 0

    def record(self, *, payments, **rest):
        if self.conflicting and any(stored.settlement for stored in payments):
            self.settle_attempts += 1
            raise SettlementConflict()
        return super().record(payments=payments, **rest)

    def apply_held(self, stored, **rest):
        if self.conflicting:
            raise SettlementConflict()
        return super().apply_held(stored, **rest)


@pytest.fixture
def conflicted(world: World) -> AlwaysConflictingInbox:
    inbox = AlwaysConflictingInbox(world.ledger)
    world.inbox = inbox
    world.recorder._inbox = inbox
    return inbox


def _held_case(world: World):
    (record,) = world.ledger.list_exceptions()
    return record


def test_al_agotar_los_intentos_el_pago_se_guarda_y_va_a_por_revisar(
    world: World, conflicted: AlwaysConflictingInbox
) -> None:
    customer, debts = world.customer_with_debts(4_500)
    charge = world.charge(debts)
    event = world.pey.pay(charge.pey_reference)

    result = world.deliver(event, webhook_id="msg_ficticio_choque")

    # El webhook responde como cualquier pago guardado: pey no tiene que reintentar.
    assert result.status is WebhookStatus.RECORDED
    assert conflicted.settle_attempts == MAX_ATTEMPTS
    assert conflicted.amounts() == {event["transactionId"]: 4_500}
    assert conflicted.reasons() == [ExceptionReason.SETTLEMENT_CONFLICT.value]
    record = _held_case(world)
    assert (record.amount_cents, record.charge_id, record.is_open) == (4_500, charge.id, True)
    # Ninguna nota cambió: el cobro sigue pendiente con lo suyo apartado.
    assert world.balance(customer) == 4_500
    assert world.statuses(debts) == [DebtStatus.OPEN]
    assert world.reserved(debts) == [4_500]
    assert world.ledger.charges[charge.id].status is ChargeStatus.PENDING
    assert world.ledger.receipts == {}

    # La misma entrega otra vez no abre un segundo caso.
    again = world.deliver(event, webhook_id="msg_ficticio_choque")
    assert again.status is WebhookStatus.DUPLICATE
    assert len(world.ledger.list_exceptions()) == 1


def test_reintentar_aplicar_salda_y_cierra_el_caso(
    world: World, conflicted: AlwaysConflictingInbox
) -> None:
    customer, debts = world.customer_with_debts(4_500)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    record = _held_case(world)

    with pytest.raises(Forbidden):
        world.recorder.retry_held(EMPLOYEE, record.id)
    with pytest.raises(Conflict) as still:
        world.recorder.retry_held(OWNER, record.id)
    assert still.value.code == "STILL_CONFLICT"
    assert _held_case(world).is_open and world.balance(customer) == 4_500

    conflicted.conflicting = False
    world.recorder.retry_held(OWNER, record.id)

    assert world.balance(customer) == 0
    assert world.statuses(debts) == [DebtStatus.PAID]
    assert world.ledger.charges[charge.id].status is ChargeStatus.PAID
    (receipt,) = world.ledger.receipts.values()
    assert receipt.amount_cents == 4_500
    closed = _held_case(world)
    assert closed.status is ExceptionStatus.RESOLVED
    assert receipt.folio in (closed.resolution_note or "")

    # Un segundo toque no aplica el pago dos veces.
    with pytest.raises(Conflict) as twice:
        world.recorder.retry_held(OWNER, record.id)
    assert twice.value.code == "EXCEPTION_NOT_OPEN"
    assert len(world.ledger.receipts) == 1


def test_reintentar_tras_vencer_el_cobro_lo_aplica_como_pago_tardio(
    world: World, conflicted: AlwaysConflictingInbox
) -> None:
    customer, debts = world.customer_with_debts(4_500)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    world.now += 3_600
    assert world.charges.sweep_expired() == 1

    conflicted.conflicting = False
    world.recorder.retry_held(OWNER, _held_case(world).id)

    assert world.balance(customer) == 0
    (receipt,) = world.ledger.receipts.values()
    assert receipt.late


def test_reintentar_no_aplica_si_el_cliente_ya_no_debe_tanto(
    world: World, conflicted: AlwaysConflictingInbox
) -> None:
    customer, debts = world.customer_with_debts(4_500)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    world.charges.cancel(charge.id)
    world.customers.cancel_debt(OWNER, debts[0].id)

    conflicted.conflicting = False
    with pytest.raises(Conflict) as cannot:
        world.recorder.retry_held(OWNER, _held_case(world).id)

    assert cannot.value.code == "CANNOT_APPLY"
    assert _held_case(world).is_open, "el caso sigue abierto para cerrarlo con una nota"
    assert world.ledger.receipts == {}


def test_solo_un_caso_por_choque_se_puede_reintentar(world: World) -> None:
    customer, debts = world.customer_with_debts(4_500)
    charge = world.charge(debts)
    paid = world.pey.pay(charge.pey_reference)
    world.deliver(paid)
    world.deliver({**paid, "transactionId": "tx-ficticia-segunda"})  # el cliente ya no debe nada
    (record,) = world.ledger.list_exceptions()
    assert record.reason != ExceptionReason.SETTLEMENT_CONFLICT.value

    with pytest.raises(Conflict) as error:
        world.recorder.retry_held(OWNER, record.id)
    assert error.value.code == "NOT_RETRYABLE"
