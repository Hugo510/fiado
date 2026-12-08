"""Abonos de punta a punta sobre la libreta en memoria: cobrar una parte, cancelar y perdonar.

El invariante de saldos se comprueba al terminar cada caso (fixture `world`).
"""

import pytest

from fiado.application.ports import IdempotencyKeyUsed
from fiado.domain.charges import Allocation, ChargeKind, ChargeStatus
from fiado.domain.debts import DebtStatus
from fiado.domain.errors import Conflict, Forbidden, NotFound, ValidationError
from fiado.domain.settlement import ExceptionReason
from tests.test_fiado_flow import EMPLOYEE, OWNER, World, _summaries


def _customer_with_aged_debts(world: World, *amounts: int):
    """Notas anotadas con un minuto de diferencia: la primera es la más vieja."""
    customer = world.customers.register(name="Lupita Ficticia", phone="5555550101", consent=True)
    debts = []
    for number, amount in enumerate(amounts, start=1):
        debts.append(
            world.customers.record_debt(
                EMPLOYEE, customer_id=customer.id, concept=f"Nota {number}", amount_cents=amount
            )
        )
        world.now += 60
    return customer, debts


def _partial(world: World, customer, amount: int, channel: str = "QR", key: str | None = None):
    return world.charges.create(
        EMPLOYEE,
        customer_id=customer.id,
        amount_cents=amount,
        channel=channel,
        idempotency_key=key,
    )


def _snapshot(world: World, customer) -> tuple[int, int, int]:
    current = world.ledger.customers[customer.id]
    return current.balance_cents, current.reserved_cents, current.available_cents


def test_un_abono_de_100_sobre_notas_de_80_y_120(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)

    charge = _partial(world, customer, 10_000)

    assert charge.allocations == (Allocation(debts[0].id, 8_000), Allocation(debts[1].id, 2_000))
    assert (charge.kind, charge.amount_cents) == (ChargeKind.PARTIAL, 10_000)
    assert _snapshot(world, customer) == (20_000, 10_000, 10_000), "apartar no baja el saldo"

    world.deliver(world.pey.pay(charge.pey_reference))

    old, new = (world.ledger.debts[d.id] for d in debts)
    assert (old.status, old.paid_cents) == (DebtStatus.PAID, 8_000)
    assert (new.status, new.paid_cents, new.remaining_cents) == (DebtStatus.OPEN, 2_000, 10_000)
    assert _snapshot(world, customer) == (10_000, 0, 10_000)
    assert world.ledger.charges[charge.id].status is ChargeStatus.PAID
    assert world.ledger.events[-1].amount_cents == 10_000


@pytest.mark.parametrize("channel", ["QR", "PUSH", "LINK"])
def test_el_abono_se_cobra_por_los_tres_canales_con_un_concepto_sin_datos(
    world: World, channel: str
) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000, 12_000)

    charge = _partial(world, customer, 5_000, channel)
    world.deliver(world.pey.pay(charge.pey_reference))

    assert world.balance(customer) == 15_000
    concept = world.pey._load()["charges"][charge.pey_reference]["concept"]
    assert "Lupita" not in concept and "5555550101" not in concept


def test_cobrar_todo_por_cantidad_es_un_cobro_completo_y_salda_todas_las_notas(
    world: World,
) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)

    charge = _partial(world, customer, 20_000)
    world.deliver(world.pey.pay(charge.pey_reference))

    assert charge.kind is ChargeKind.FULL
    assert world.statuses(debts) == [DebtStatus.PAID, DebtStatus.PAID]
    assert _snapshot(world, customer) == (0, 0, 0)


def test_dos_abonos_seguidos_van_bajando_la_nota_mas_vieja(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)

    for amount in (3_000, 6_000):
        charge = _partial(world, customer, amount)
        world.deliver(world.pey.pay(charge.pey_reference))

    old, new = (world.ledger.debts[d.id] for d in debts)
    assert (old.status, new.paid_cents, new.remaining_cents) == (DebtStatus.PAID, 1_000, 11_000)
    assert world.balance(customer) == 11_000


def test_un_peso_apartado_no_entra_en_otro_cobro(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    first = _partial(world, customer, 15_000)

    with pytest.raises(ValidationError) as above:
        _partial(world, customer, 5_001)
    second = _partial(world, customer, 5_000)
    with pytest.raises(Conflict) as nothing:
        _partial(world, customer, 1_000)
    with pytest.raises(Conflict) as taken:
        world.charge(debts[:1])

    assert above.value.code == "AMOUNT_ABOVE_AVAILABLE"
    assert (nothing.value.code, taken.value.code) == ("NOTHING_AVAILABLE", "DEBT_NOT_OPEN")
    assert second.allocations == (Allocation(debts[1].id, 5_000),)
    assert world.reserved(debts) == [8_000, 12_000]
    assert first.amount_cents + second.amount_cents == world.balance(customer)


def test_el_abono_respeta_el_minimo_salvo_que_pague_todo_lo_disponible(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 1_500)

    with pytest.raises(ValidationError) as low:
        _partial(world, customer, 999)
    assert low.value.code == "AMOUNT_BELOW_MINIMUM"
    held = _partial(world, customer, 1_000)
    rest = _partial(world, customer, 500)  # menos que el mínimo, pero es todo lo disponible

    assert (held.kind, rest.kind) == (ChargeKind.PARTIAL, ChargeKind.FULL)


def test_un_cobro_por_cantidad_valida_el_cliente_el_monto_y_la_forma(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 5_000)
    cases = [
        (dict(customer_id="no-existe", amount_cents=1_000), NotFound, "CUSTOMER_NOT_FOUND"),
        (dict(customer_id=customer.id, amount_cents="1000"), ValidationError, "INVALID_AMOUNT"),
        (dict(customer_id=customer.id, amount_cents=None), ValidationError, "INVALID_AMOUNT"),
        (dict(amount_cents=1_000), NotFound, "CUSTOMER_NOT_FOUND"),
        (dict(), ValidationError, "INVALID_CHARGE_TARGET"),
        (
            dict(customer_id=customer.id, amount_cents=1_000, debt_ids=[debts[0].id]),
            ValidationError,
            "INVALID_CHARGE_TARGET",
        ),
    ]
    for arguments, kind, code in cases:
        with pytest.raises(kind) as error:
            world.charges.create(EMPLOYEE, channel="QR", **arguments)
        assert error.value.code == code
    assert world.ledger.charges == {}


def test_si_hacen_falta_mas_de_20_notas_el_cobro_cubre_las_20_mas_viejas(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, *([1_000] * 22))

    charge = _partial(world, customer, 22_000)

    assert (charge.truncated, charge.amount_cents, len(charge.allocations)) == (True, 20_000, 20)
    assert charge.debt_ids == tuple(d.id for d in debts[:20])
    assert _snapshot(world, customer) == (22_000, 20_000, 2_000)


def test_doble_toque_en_un_abono_devuelve_el_mismo_cobro(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000)

    first = _partial(world, customer, 3_000, key="clave-abono-0001")
    again = _partial(world, customer, 3_000, key="clave-abono-0001")

    assert again.id == first.id and len(world.ledger.charges) == 1
    assert _snapshot(world, customer) == (8_000, 3_000, 5_000)


def test_si_las_notas_cambian_al_apartar_se_vuelve_a_leer_y_se_reintenta(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    reserve = world.ledger.reserve_charge
    calls = []

    def racing(charge, *, idempotency_key):
        calls.append(charge)
        if len(calls) == 1:
            # Otro cobro se adelanta y aparta la nota más vieja entre la lectura y la escritura.
            world.ledger.reserve_charge = reserve
            world.charge(debts[:1])
            world.ledger.reserve_charge = racing
        reserve(charge, idempotency_key=idempotency_key)

    world.ledger.reserve_charge = racing
    charge = _partial(world, customer, 10_000)

    assert len(calls) == 2, "el primer intento chocó y el segundo repartió de nuevo"
    assert charge.allocations == (Allocation(debts[1].id, 10_000),)
    assert world.reserved(debts) == [8_000, 10_000]


def test_tras_tres_choques_al_apartar_el_cobro_falla_sin_apartar_nada(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000)
    attempts = []

    def always_conflicts(charge, *, idempotency_key):
        attempts.append(charge.id)
        raise Conflict("Una de las notas ya no tiene esa cantidad disponible.", "X")

    world.ledger.reserve_charge = always_conflicts
    with pytest.raises(Conflict):
        _partial(world, customer, 5_000)

    assert len(attempts) == 3 and world.reserved(debts) == [0]


def test_la_clave_usada_por_otro_intento_simultaneo_devuelve_ese_cobro(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000)
    first = _partial(world, customer, 3_000, key="clave-abono-0002")
    world.ledger.find_charge_by_idempotency_key = lambda key: None  # aún no visible al leer
    reserve = world.ledger.reserve_charge

    def used(charge, *, idempotency_key):
        with pytest.raises(IdempotencyKeyUsed):
            reserve(charge, idempotency_key=idempotency_key)
        raise IdempotencyKeyUsed(first.id)

    world.ledger.reserve_charge = used

    assert _partial(world, customer, 3_000, key="clave-abono-0002").id == first.id


# --- Cancelar un cobro -------------------------------------------------------------


def test_cancelar_un_cobro_suelta_lo_apartado_y_repetirlo_no_cambia_nada(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    charge = _partial(world, customer, 10_000)

    cancelled = world.charges.cancel(charge.id)
    again = world.charges.cancel(charge.id)

    assert cancelled.status is again.status is ChargeStatus.CANCELLED
    assert world.reserved(debts) == [0, 0]
    assert _snapshot(world, customer) == (20_000, 0, 20_000)
    with pytest.raises(NotFound):
        world.charges.cancel("no-existe")


def test_un_cobro_pagado_o_vencido_ya_no_se_cancela(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000, 12_000)
    paid = _partial(world, customer, 5_000)
    world.deliver(world.pey.pay(paid.pey_reference))
    expired = _partial(world, customer, 5_000)
    world.now = expired.valid_until + 121
    world.charges.sweep_expired()

    for charge in (paid, expired):
        with pytest.raises(Conflict) as error:
            world.charges.cancel(charge.id)
        assert error.value.code == "CHARGE_NOT_PENDING"


def test_el_pago_de_un_cobro_cancelado_o_vencido_se_aplica_a_lo_mas_viejo(world: World) -> None:
    """Pago tardío: el cobro ya soltó lo apartado, así que va a las notas más viejas."""
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    cancelled = _partial(world, customer, 5_000)
    world.charges.cancel(cancelled.id)
    expired = _partial(world, customer, 6_000)
    world.now = expired.valid_until + 121
    assert world.charges.get(expired.id).status is ChargeStatus.EXPIRED

    world.deliver(world.pey.pay(cancelled.pey_reference))
    world.deliver(world.pey.pay(expired.pey_reference))

    assert world.inbox.reasons() == []
    assert world.balance(customer) == 9_000
    assert [world.ledger.debts[d.id].paid_cents for d in debts] == [8_000, 3_000]
    first, second = sorted(world.ledger.receipts.values(), key=lambda r: r.id)
    assert [(line.concept, line.cents) for line in first.lines] == [("Nota 1", 5_000)]
    assert [(line.concept, line.cents) for line in second.lines] == [
        ("Nota 1", 3_000),
        ("Nota 2", 3_000),
    ]
    assert (first.late, first.applied_as.value, first.balance_after_cents) == (True, "LATE", 15_000)
    assert second.balance_after_cents == 9_000 and first.folio != second.folio


def test_un_segundo_pago_de_un_abono_se_aplica_como_pago_adicional(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    charge = _partial(world, customer, 5_000)

    world.deliver(world.pey.pay(charge.pey_reference))
    world.deliver(world.pey.pay(charge.pey_reference))

    assert world.inbox.reasons() == []
    assert world.balance(customer) == 10_000
    assert [world.ledger.debts[d.id].paid_cents for d in debts] == [8_000, 2_000]
    kinds = sorted(r.applied_as.value for r in world.ledger.receipts.values())
    assert kinds == ["ADDITIONAL", "CHARGE"]
    assert not any(r.late for r in world.ledger.receipts.values())


def test_un_pago_tardio_mayor_a_lo_disponible_va_a_por_revisar_completo(world: World) -> None:
    """Todo o nada: no se reparte una parte a notas y otra a excepción."""
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    cancelled = _partial(world, customer, 15_000)
    world.charges.cancel(cancelled.id)
    held = _partial(world, customer, 10_000)  # otro cobro vigente aparta $100.00

    world.deliver(world.pey.pay(cancelled.pey_reference))

    assert world.inbox.reasons() == [ExceptionReason.OVERPAYMENT.value]
    assert world.balance(customer) == 20_000 and world.ledger.receipts == {}
    assert [world.ledger.debts[d.id].paid_cents for d in debts] == [0, 0]
    assert world.charges.get(held.id).status is ChargeStatus.PENDING


def test_cada_pago_saldado_deja_un_comprobante_con_folio_y_sus_notas(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000, 12_000)
    charge = _partial(world, customer, 10_000)

    world.deliver(world.pey.pay(charge.pey_reference))

    [receipt] = world.ledger.receipts.values()
    assert world.charges.get(charge.id).receipt_id == receipt.id
    assert (receipt.amount_cents, receipt.balance_after_cents) == (10_000, 10_000)
    assert (receipt.customer_first_name, receipt.kind.value) == ("Lupita", "PARTIAL")
    assert (receipt.origin.value, receipt.channel.value, receipt.late) == ("COUNTER", "QR", False)
    assert [(line.concept, line.cents) for line in receipt.lines] == [
        ("Nota 1", 8_000),
        ("Nota 2", 2_000),
    ]
    event = world.ledger.events[-1]
    assert (event.type, event.receipt_id, event.origin) == ("CHARGE_PAID", receipt.id, "COUNTER")


def test_los_cobros_en_curso_de_un_cliente_no_incluyen_los_vencidos(world: World) -> None:
    customer, _ = _customer_with_aged_debts(world, 8_000, 12_000)
    other, _ = _customer_with_aged_debts(world, 3_000)
    old = _partial(world, customer, 5_000)
    _partial(world, other, 3_000)
    world.now += 300
    recent = _partial(world, customer, 4_000)

    assert [c.id for c in world.charges.pending_of(customer.id)] == [old.id, recent.id]
    world.now = old.valid_until + 121
    assert [c.id for c in world.charges.pending_of(customer.id)] == [recent.id]


# --- Perdonar el resto y cancelar notas --------------------------------------------


def test_perdonar_el_resto_baja_el_saldo_y_no_cuenta_como_cobrado(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    charge = _partial(world, customer, 3_000)
    world.deliver(world.pey.pay(charge.pey_reference))

    forgiven = world.customers.forgive_debt(OWNER, debts[0].id)

    stored = world.ledger.debts[debts[0].id]
    assert forgiven == stored
    assert (stored.status, stored.paid_cents, stored.forgiven_cents) == (
        DebtStatus.FORGIVEN, 3_000, 5_000,
    )  # fmt: skip
    assert (stored.forgiven_by, stored.closed_at) == ("dev-owner", world.now)
    assert _snapshot(world, customer) == (12_000, 0, 12_000)
    day = _summaries(world).day(OWNER)
    assert (day.collected_cents, day.collected_count) == (3_000, 1), "lo perdonado no es cobro"


def test_perdonar_exige_dueno_pago_parcial_y_nada_apartado(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    paid = _partial(world, customer, 3_000)
    world.deliver(world.pey.pay(paid.pey_reference))
    pending = _partial(world, customer, 2_000)

    cases = [
        (EMPLOYEE, debts[0].id, Forbidden, "FORBIDDEN"),
        (OWNER, "no-existe", NotFound, "DEBT_NOT_FOUND"),
        (OWNER, debts[1].id, Conflict, "DEBT_NOT_PARTLY_PAID"),
        (OWNER, debts[0].id, Conflict, "DEBT_RESERVED"),
    ]
    for actor, debt_id, kind, code in cases:
        with pytest.raises(kind) as error:
            world.customers.forgive_debt(actor, debt_id)
        assert error.value.code == code

    world.charges.cancel(pending.id)
    world.customers.forgive_debt(OWNER, debts[0].id)
    with pytest.raises(Conflict) as closed:
        world.customers.forgive_debt(OWNER, debts[0].id)
    assert closed.value.code == "DEBT_NOT_OPEN"


def test_una_nota_con_pagos_o_con_un_cobro_en_curso_no_se_cancela(world: World) -> None:
    customer, debts = _customer_with_aged_debts(world, 8_000, 12_000)
    paid = _partial(world, customer, 3_000)
    world.deliver(world.pey.pay(paid.pey_reference))
    world.charge(debts[1:])

    with pytest.raises(Conflict) as partly:
        world.customers.cancel_debt(OWNER, debts[0].id)
    with pytest.raises(Conflict) as reserved:
        world.customers.cancel_debt(OWNER, debts[1].id)

    assert (partly.value.code, reserved.value.code) == ("DEBT_PARTLY_PAID", "DEBT_RESERVED")
    assert world.balance(customer) == 17_000


# --- Choque entre transacciones en DynamoDB ----------------------------------------


def test_un_choque_entre_transacciones_de_dynamodb_cuenta_como_conflicto_reintentable() -> None:
    from botocore.exceptions import ClientError

    from fiado.domain.charges import new_charge, split_whole_debts
    from fiado.domain.customers import new_customer
    from fiado.domain.debts import new_debt
    from fiado.domain.payments import Channel
    from fiado.infrastructure.dynamodb_ledger import DynamoDbLedger

    class Colliding:
        def get_item(self, **_: object) -> dict[str, object]:
            return {}  # cancelar una nota lee antes a su cliente

        def transact_write_items(self, **_: object) -> None:
            raise ClientError(
                {
                    "Error": {"Code": "TransactionCanceledException", "Message": "x"},
                    "CancellationReasons": [{"Code": "None"}, {"Code": "TransactionConflict"}],
                },
                "TransactWriteItems",
            )

    ledger = DynamoDbLedger(client=Colliding(), table_name="tabla", store_id="tienda-demo")
    customer = new_customer(
        customer_id="c", name="Lupita Ficticia", phone="5555550101", consent=True, now=1
    )
    debt = new_debt(
        debt_id="d", customer_id="c", concept="Pan", amount_cents=1_000, created_by="u", now=1
    )
    charge = new_charge(
        charge_id="k", customer=customer, split=split_whole_debts(customer, [debt]),
        channel=Channel.QR, created_by="u", now=1, validity_seconds=600,
    )  # fmt: skip

    for write in (
        lambda: ledger.reserve_charge(charge, idempotency_key=None),
        lambda: ledger.close_charge(charge, ChargeStatus.CANCELLED),
        lambda: ledger.cancel_debt(debt, at=2),
    ):
        with pytest.raises(Conflict):
            write()
