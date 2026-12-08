"""«No reconozco esta nota»: marcar, quitar y resolver, y que ningún cobro la tome.

Todo en memoria, con el simulador de pey. El invariante de saldos, que ya
incluye lo que cada cliente tiene en duda, se comprueba al terminar cada caso
(fixture `world`). Lo mismo contra DynamoDB Local está en
tests/integration/test_disputes_dynamodb.py.
"""

from dataclasses import replace
from datetime import date

import pytest

from fiado.application.ports import DEBT_DISPUTED_EVENT
from fiado.application.rate_limits import NEW_DISPUTES_PER_DAY
from fiado.application.summary import Summaries
from fiado.domain.charges import ChargeOrigin, ChargeStatus
from fiado.domain.debts import (
    DebtStatus,
    DisputeReason,
    DisputeResolution,
    ForgiveReason,
)
from fiado.domain.errors import Conflict, Forbidden, NotFound, TooManyRequests, ValidationError
from fiado.domain.settlement import ExceptionReason
from fiado.entrypoints import presenters
from tests.test_fiado_flow import EMPLOYEE, OWNER
from tests.test_payday import FRIDAY, Town
from tests.test_settlement_conflict import AlwaysConflictingInbox

DAY = 24 * 60 * 60


@pytest.fixture
def town(world) -> Town:
    return Town(world)


def _lupita(town: Town, *amounts: int):
    """Lupita con sus notas (la primera es la más vieja) y el token de su enlace."""
    customer = town.world.customers.register(
        name="Lupita Ficticia", phone="5555550101", consent=True
    )
    debts = []
    for number, amount in enumerate(amounts, start=1):
        debts.append(
            town.world.customers.record_debt(
                EMPLOYEE, customer_id=customer.id, concept=f"Nota {number}", amount_cents=amount
            )
        )
        town.world.now += 60
    return customer, debts, town.links.share(customer.id).token


def _state(town: Town, customer) -> tuple[int, int, int, int]:
    """Saldo, apartado, en duda y disponible del cliente."""
    current = town.ledger.customers[customer.id]
    return (
        current.balance_cents,
        current.reserved_cents,
        current.disputed_cents,
        current.available_cents,
    )


def _debt(town: Town, debt):
    return town.ledger.debts[debt.id]


def _code(error_type, call) -> str:
    with pytest.raises(error_type) as caught:
        call()
    return caught.value.code


# --- Marcar y quitar -------------------------------------------------------------------


def test_marcar_una_nota_no_cambia_el_saldo_y_baja_lo_disponible(town: Town) -> None:
    lupita, (old, new), token = _lupita(town, 9_000, 12_000)

    marked = town.public.dispute(token, old.id, reason="NOT_ME")

    assert marked.in_dispute and marked.dispute_reason is DisputeReason.NOT_ME
    assert _state(town, lupita) == (21_000, 0, 9_000, 12_000), "el saldo no cambia"
    assert town.ledger.customers[lupita.id].disputed_count == 1
    assert (_debt(town, old).available_cents, _debt(town, new).available_cents) == (0, 12_000)
    account = presenters.public_account(town.public.account(token))
    assert account["customer"]["balanceCents"] == 21_000
    assert account["customer"]["disputedCents"] == 9_000
    assert account["customer"]["availableCents"] == 12_000
    assert account["debts"][0]["dispute"] == {"open": True, "reason": "NOT_ME", "resolution": None}
    assert account["debts"][1]["dispute"] is None


def test_la_tienda_recibe_un_aviso_que_no_es_un_pago(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)

    town.public.dispute(token, debt.id, reason="WRONG_AMOUNT")

    [event] = town.ledger.list_events(after="")
    assert event.type == DEBT_DISPUTED_EVENT
    assert (event.customer_name, event.amount_cents) == ("Lupita", 9_000), "solo el nombre de pila"
    assert (event.customer_id, event.debt_id, event.receipt_id) == (lupita.id, debt.id, None)
    assert town.ledger.receipts == {}


@pytest.mark.parametrize("reason", [None, "", "OTRO", "no fui yo", 7])
def test_el_motivo_sale_de_una_lista_fija(town: Town, reason: object) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)

    code = _code(ValidationError, lambda: town.public.dispute(token, debt.id, reason=reason))

    assert code == "INVALID_DISPUTE_REASON"
    assert _state(town, lupita) == (9_000, 0, 0, 9_000)


def test_una_nota_con_cobro_en_curso_no_se_puede_marcar(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    charge = town.world.charges.create(EMPLOYEE, debt_ids=[debt.id], channel="QR")

    assert _code(Conflict, lambda: town.public.dispute(token, debt.id, reason="NOT_ME")) == (
        "DEBT_RESERVED"
    )
    assert _state(town, lupita) == (9_000, 9_000, 0, 0)

    town.world.charges.cancel(charge.id)
    assert town.public.dispute(token, debt.id, reason="NOT_ME").in_dispute


def test_un_cobro_ya_vencido_se_suelta_antes_de_marcar(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    charge = town.world.charges.create(EMPLOYEE, debt_ids=[debt.id], channel="QR")
    town.world.now = charge.valid_until + 121  # venció y nadie lo ha soltado

    town.public.dispute(token, debt.id, reason="NOT_ME")

    assert town.ledger.charges[charge.id].status is ChargeStatus.EXPIRED
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)


def test_una_nota_con_pagos_parciales_se_marca_por_lo_que_falta(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.pay_part(lupita, 4_000)

    marked = town.public.dispute(token, debt.id, reason="ALREADY_PAID")

    assert marked.disputed_cents == 5_000
    assert _state(town, lupita) == (5_000, 0, 5_000, 0)


def test_el_cliente_quita_su_duda_y_puede_volver_a_marcarla(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")

    withdrawn = town.public.withdraw_dispute(token, debt.id)

    assert not withdrawn.in_dispute and withdrawn.disputed_at is None
    assert _state(town, lupita) == (9_000, 0, 0, 9_000)
    assert town.ledger.customers[lupita.id].disputed_count == 0
    assert _code(Conflict, lambda: town.public.withdraw_dispute(token, debt.id)) == (
        "DEBT_NOT_DISPUTED"
    )
    # La tienda aún no la resuelve: puede volver a marcarla, con otro motivo.
    again = town.public.dispute(token, debt.id, reason="WRONG_AMOUNT")
    assert again.dispute_reason is DisputeReason.WRONG_AMOUNT
    assert _code(Conflict, lambda: town.public.dispute(token, debt.id, reason="NOT_ME")) == (
        "DEBT_ALREADY_DISPUTED"
    )


def test_cinco_dudas_al_dia_por_cliente(town: Town) -> None:
    lupita, debts, token = _lupita(town, *([1_000] * 6))
    assert NEW_DISPUTES_PER_DAY.max_calls == 5
    for debt in debts[:5]:
        town.public.dispute(token, debt.id, reason="NOT_ME")
    # Un intento inválido no gasta el límite; quitar una duda tampoco lo devuelve.
    with pytest.raises(ValidationError):
        town.public.dispute(token, debts[5].id, reason="OTRO")
    town.public.withdraw_dispute(token, debts[0].id)

    with pytest.raises(TooManyRequests):
        town.public.dispute(token, debts[5].id, reason="NOT_ME")

    assert town.ledger.customers[lupita.id].disputed_count == 4
    assert not _debt(town, debts[5]).in_dispute
    town.world.now += DAY
    assert town.public.dispute(token, debts[5].id, reason="NOT_ME").in_dispute


def test_la_nota_de_otro_cliente_responde_como_una_que_no_existe(town: Town) -> None:
    _, (hers,), token = _lupita(town, 9_000)
    other = town.customer("Beto Ficticio", "5555550102", 5_000)
    [his] = town.ledger.list_open_debts(other.id)

    for debt_id in (his.id, "noexiste", "../etc", ""):
        assert _code(
            NotFound, lambda i=debt_id: town.public.dispute(token, i, reason="NOT_ME")
        ) == ("DEBT_NOT_FOUND")
        assert _code(NotFound, lambda i=debt_id: town.public.withdraw_dispute(token, i)) == (
            "DEBT_NOT_FOUND"
        )
    assert not _debt(town, his).in_dispute and not _debt(town, hers).in_dispute


def test_una_nota_cerrada_no_se_puede_marcar(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.world.customers.cancel_debt(OWNER, debt.id)

    assert _code(Conflict, lambda: town.public.dispute(token, debt.id, reason="NOT_ME")) == (
        "DEBT_NOT_OPEN"
    )


# --- Ningún cobro nuevo, de ningún origen, aparta una nota en duda ----------------------


def _with_old_note_disputed(town: Town):
    """Lupita debe $90 (en duda, la más vieja) y $120. Solo los $120 se pueden cobrar."""
    lupita, (old, new), token = _lupita(town, 9_000, 12_000)
    town.public.dispute(token, old.id, reason="NOT_ME")
    return lupita, old, new, token


def _counter_everything(town: Town, lupita, old, new, token):
    available = town.ledger.customers[lupita.id].available_cents
    return town.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=available, channel="QR"
    )


def _counter_chosen_notes(town: Town, lupita, old, new, token):
    return town.world.charges.create(EMPLOYEE, debt_ids=[new.id], channel="QR")


def _counter_partial(town: Town, lupita, old, new, token):
    return town.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=5_000, channel="PUSH"
    )


def _counter_link(town: Town, lupita, old, new, token):
    return town.world.charges.create(
        OWNER, customer_id=lupita.id, amount_cents=5_000, channel="LINK"
    )


def _customer_everything(town: Town, lupita, old, new, token):
    return town.public.pay(token, channel="QR", everything=True).charge


def _customer_partial(town: Town, lupita, old, new, token):
    return town.public.pay(token, channel="PUSH", amount_cents=5_000).charge


def _payday_automatic(town: Town, lupita, old, new, token):
    town.fridays(lupita)
    town.at(FRIDAY, 10)
    assert town.paydays.run().sent == 1
    [charge] = town.pushes(lupita)
    return charge


def _payday_one_touch(town: Town, lupita, old, new, token):
    town.fridays(lupita, auto=False)
    town.at(FRIDAY, 12)
    return town.paydays.push_now(EMPLOYEE, lupita.id)


ORIGINS = {
    "mostrador: cobrar todo": (_counter_everything, 12_000),
    "mostrador: notas elegidas": (_counter_chosen_notes, 12_000),
    "mostrador: abono con solicitud al celular": (_counter_partial, 5_000),
    "mostrador: abono con link de pago": (_counter_link, 5_000),
    "cliente: pagar todo": (_customer_everything, 12_000),
    "cliente: abono": (_customer_partial, 5_000),
    "día de pago: cobro automático": (_payday_automatic, 12_000),
    "día de pago: mandar el cobro de un toque": (_payday_one_touch, 12_000),
}


@pytest.mark.parametrize("origin", ORIGINS)
def test_ningun_cobro_nuevo_aparta_la_nota_en_duda(town: Town, origin: str) -> None:
    create, expected = ORIGINS[origin]
    lupita, old, new, token = _with_old_note_disputed(town)

    charge = create(town, lupita, old, new, token)

    # La nota en duda es la más vieja: sin la duda, todo cobro habría empezado por ella.
    assert charge.debt_ids == (new.id,), origin
    assert charge.amount_cents == expected
    assert (_debt(town, old).reserved_cents, _debt(town, old).paid_cents) == (0, 0)
    assert _state(town, lupita) == (21_000, expected, 9_000, 12_000 - expected)

    town.world.deliver(town.world.pey.pay(charge.pey_reference))

    assert _debt(town, old).paid_cents == 0 and _debt(town, old).in_dispute
    assert _state(town, lupita) == (21_000 - expected, 0, 9_000, 12_000 - expected)


@pytest.mark.parametrize("origin", ORIGINS)
def test_con_todo_en_duda_ningun_origen_crea_un_cobro(town: Town, origin: str) -> None:
    create, _ = ORIGINS[origin]
    lupita, old, new, token = _with_old_note_disputed(town)
    town.public.dispute(token, new.id, reason="WRONG_AMOUNT")
    assert _state(town, lupita) == (21_000, 0, 21_000, 0)

    if create is _payday_automatic:
        town.fridays(lupita)
        town.at(FRIDAY, 10)
        report = town.paydays.run()
        assert (report.sent, report.failed) == (0, 0)
    else:
        with pytest.raises((Conflict, ValidationError)) as refused:
            create(town, lupita, old, new, token)
        assert refused.value.code in {
            "NOTHING_AVAILABLE",
            "DEBT_DISPUTED",
            "AMOUNT_ABOVE_AVAILABLE",
            "INVALID_AMOUNT",  # «cobrar todo» con cero disponible
        }

    assert town.ledger.charges == {}, origin
    assert _state(town, lupita) == (21_000, 0, 21_000, 0)


def test_elegir_la_nota_en_duda_para_un_cobro_falla_y_dice_por_que(town: Town) -> None:
    lupita, old, new, _ = _with_old_note_disputed(town)

    for chosen in ([old.id], [old.id, new.id]):
        code = _code(
            Conflict,
            lambda ids=chosen: town.world.charges.create(EMPLOYEE, debt_ids=ids, channel="QR"),
        )
        assert code == "DEBT_DISPUTED"
    assert town.ledger.charges == {}


def test_un_cobro_no_puede_pasar_de_lo_que_queda_sin_la_duda(town: Town) -> None:
    lupita, old, new, token = _with_old_note_disputed(town)

    for create in (
        lambda: town.world.charges.create(
            EMPLOYEE, customer_id=lupita.id, amount_cents=12_001, channel="QR"
        ),
        lambda: town.public.pay(token, channel="QR", amount_cents=21_000),
    ):
        assert _code(ValidationError, create) == "AMOUNT_ABOVE_AVAILABLE"
    assert town.ledger.charges == {}


def test_hoy_cobran_muestra_al_cliente_con_todo_en_duda_y_no_le_manda_cobro(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")
    town.fridays(lupita)
    town.at(FRIDAY, 10)

    assert town.paydays.run().sent == 0
    [entry] = town.paydays.today().entries
    view = presenters.today_entry(entry, EMPLOYEE)

    assert (view["customer"]["availableCents"], view["customer"]["disputedCents"]) == (0, 9_000)
    assert town.pushes(lupita) == []
    assert _code(Conflict, lambda: town.paydays.push_now(EMPLOYEE, lupita.id)) == (
        "NOTHING_AVAILABLE"
    )
    # Su fecha avanza al día siguiente, como la de cualquiera.
    town.at(date(2026, 12, 12), 10)
    assert town.paydays.run().advanced == 1
    assert town.ledger.customers[lupita.id].next_due_date == "2026-12-18"


# --- Pagos que no son un cobro nuevo ----------------------------------------------------


def test_un_pago_tardio_no_se_aplica_a_la_nota_en_duda(town: Town) -> None:
    """El cobro se canceló, la nota quedó en duda y después llegó el pago: va a «Por revisar»."""
    lupita, (debt,), token = _lupita(town, 9_000)
    charge = town.world.charges.create(EMPLOYEE, debt_ids=[debt.id], channel="QR")
    town.world.charges.cancel(charge.id)
    town.public.dispute(token, debt.id, reason="NOT_ME")

    town.world.deliver(town.world.pey.pay(charge.pey_reference))

    assert town.world.inbox.reasons() == [ExceptionReason.OVERPAYMENT.value]
    assert _debt(town, debt).paid_cents == 0 and _debt(town, debt).in_dispute
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)
    assert town.ledger.receipts == {}


def test_un_pago_tardio_va_a_las_otras_notas_y_salta_la_que_esta_en_duda(town: Town) -> None:
    lupita, (old, new), token = _lupita(town, 9_000, 12_000)
    charge = town.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=5_000, channel="QR"
    )
    assert charge.debt_ids == (old.id,)
    town.world.charges.cancel(charge.id)
    town.public.dispute(token, old.id, reason="NOT_ME")

    town.world.deliver(town.world.pey.pay(charge.pey_reference))

    assert town.world.inbox.reasons() == []
    assert (_debt(town, old).paid_cents, _debt(town, new).paid_cents) == (0, 5_000)
    assert _state(town, lupita) == (16_000, 0, 9_000, 7_000)


def test_un_pago_adicional_no_se_aplica_a_la_nota_en_duda(town: Town) -> None:
    lupita, (old, new), token = _lupita(town, 9_000, 5_000)
    charge = town.world.charges.create(EMPLOYEE, debt_ids=[new.id], channel="QR")
    town.world.deliver(town.world.pey.pay(charge.pey_reference))
    town.public.dispute(token, old.id, reason="NOT_ME")

    # El cliente paga otra vez el mismo código: lo único que debe está en duda.
    town.world.deliver(town.world.pey.pay(charge.pey_reference))

    assert town.world.inbox.reasons() == [ExceptionReason.OVERPAYMENT.value]
    assert _debt(town, old).paid_cents == 0
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)
    assert len(town.ledger.receipts) == 1


def test_reintentar_aplicar_un_pago_guardado_no_toca_la_nota_en_duda(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    world = town.world
    inbox = AlwaysConflictingInbox(world.ledger)
    world.inbox = world.recorder._inbox = inbox
    charge = world.charges.create(EMPLOYEE, debt_ids=[debt.id], channel="QR")
    world.deliver(world.pey.pay(charge.pey_reference))  # se guardó sin aplicar
    [held] = world.ledger.list_exceptions()
    world.now += 3_600
    assert world.charges.sweep_expired() == 1
    town.public.dispute(token, debt.id, reason="NOT_ME")

    inbox.conflicting = False
    with pytest.raises(Conflict):
        world.recorder.retry_held(OWNER, held.id)

    assert world.ledger.get_exception(held.id).is_open
    assert _debt(town, debt).paid_cents == 0 and _debt(town, debt).in_dispute
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)
    assert world.ledger.receipts == {}

    # Resuelta la duda, el mismo pago sí se aplica.
    town.disputes.resolve(EMPLOYEE, debt.id, "KEPT")
    world.recorder.retry_held(OWNER, held.id)
    assert _state(town, lupita) == (0, 0, 0, 0)


# --- Resolver ---------------------------------------------------------------------------


def test_si_es_suya_la_resuelve_un_empleado_y_la_nota_vuelve_a_los_cobros(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")
    town.world.now += 600

    kept = town.disputes.resolve(EMPLOYEE, debt.id, "KEPT")

    assert not kept.in_dispute and kept.status is DebtStatus.OPEN
    assert (kept.dispute_resolution, kept.dispute_resolved_by, kept.dispute_resolved_at) == (
        DisputeResolution.KEPT,
        EMPLOYEE.user_id,
        town.world.now,
    )
    assert _state(town, lupita) == (9_000, 0, 0, 9_000)
    assert _debt(town, debt).available_cents == 9_000, "monto − pagado − perdonado − apartado"
    [shown] = presenters.public_account(town.public.account(token))["debts"]
    assert shown["dispute"] == {"open": False, "reason": "NOT_ME", "resolution": "KEPT"}
    # Resuelta, ya no se puede volver a marcar; y sí vuelve a entrar en un cobro.
    assert _code(Conflict, lambda: town.public.dispute(token, debt.id, reason="NOT_ME")) == (
        "DISPUTE_RESOLVED"
    )
    charge = town.public.pay(token, channel="QR", everything=True).charge
    assert (charge.debt_ids, charge.origin) == ((debt.id,), ChargeOrigin.CUSTOMER)
    assert _code(Conflict, lambda: town.disputes.resolve(OWNER, debt.id, "KEPT")) == (
        "DEBT_NOT_DISPUTED"
    )


def test_resolver_con_pagos_parciales_devuelve_solo_lo_que_falta(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.pay_part(lupita, 4_000)
    town.public.dispute(token, debt.id, reason="WRONG_AMOUNT")

    town.disputes.resolve(OWNER, debt.id, "KEPT")

    assert _debt(town, debt).available_cents == 5_000
    assert _state(town, lupita) == (5_000, 0, 0, 5_000)


def test_cancelar_la_nota_en_duda_es_solo_de_la_duena(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")

    with pytest.raises(Forbidden):
        town.disputes.resolve(EMPLOYEE, debt.id, "CANCELLED")
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)

    cancelled = town.disputes.resolve(OWNER, debt.id, "CANCELLED")

    assert cancelled.status is DebtStatus.CANCELLED
    assert (cancelled.dispute_resolution, cancelled.dispute_resolved_by) == (
        DisputeResolution.CANCELLED,
        OWNER.user_id,
    )
    assert _state(town, lupita) == (0, 0, 0, 0)
    assert town.ledger.customers[lupita.id].disputed_count == 0
    # La nota desaparece de sus pendientes.
    assert presenters.public_account(town.public.account(token))["debts"] == []


def test_con_pagos_no_se_cancela_se_perdona_lo_que_falta(town: Town) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.pay_part(lupita, 4_000)
    town.public.dispute(token, debt.id, reason="ALREADY_PAID")

    assert _code(Conflict, lambda: town.disputes.resolve(OWNER, debt.id, "CANCELLED")) == (
        "DEBT_PARTLY_PAID"
    )
    with pytest.raises(Forbidden):
        town.disputes.resolve(EMPLOYEE, debt.id, "FORGIVEN")

    forgiven = town.disputes.resolve(OWNER, debt.id, "FORGIVEN")

    assert (forgiven.status, forgiven.forgiven_cents, forgiven.forgive_reason) == (
        DebtStatus.FORGIVEN,
        5_000,
        ForgiveReason.FORGIVEN,
    )
    assert forgiven.dispute_resolution is DisputeResolution.FORGIVEN
    assert _state(town, lupita) == (0, 0, 0, 0)
    assert len(town.ledger.receipts) == 1, "perdonar no genera comprobante"


def test_sin_pagos_no_se_perdona_se_cancela(town: Town) -> None:
    _, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")

    assert _code(Conflict, lambda: town.disputes.resolve(OWNER, debt.id, "FORGIVEN")) == (
        "DEBT_NOT_PARTLY_PAID"
    )


@pytest.mark.parametrize("resolution", [None, "", "SI", "PAID", 3])
def test_resolver_exige_una_resolucion_conocida(town: Town, resolution: object) -> None:
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="NOT_ME")

    assert _code(ValidationError, lambda: town.disputes.resolve(OWNER, debt.id, resolution)) == (
        "INVALID_DISPUTE_RESOLUTION"
    )
    assert _state(town, lupita) == (9_000, 0, 9_000, 0)


def test_cancelar_desde_la_cuenta_del_cliente_tambien_cierra_la_duda(town: Town) -> None:
    """La dueña cancela la nota por el camino de siempre, sin pasar por «resolver»."""
    lupita, (first, second), token = _lupita(town, 9_000, 12_000)
    town.pay_part(lupita, 4_000)  # abona a la más vieja
    town.public.dispute(token, first.id, reason="NOT_ME")
    town.public.dispute(token, second.id, reason="NOT_ME")
    assert _state(town, lupita) == (17_000, 0, 17_000, 0)

    forgiven = town.world.customers.forgive_debt(OWNER, first.id)
    cancelled = town.world.customers.cancel_debt(OWNER, second.id)

    assert forgiven.dispute_resolution is DisputeResolution.FORGIVEN
    assert cancelled.dispute_resolution is DisputeResolution.CANCELLED
    assert _state(town, lupita) == (0, 0, 0, 0)
    assert town.ledger.customers[lupita.id].disputed_count == 0


def test_la_lista_de_notas_en_duda_sale_de_los_clientes_que_tienen_alguna(town: Town) -> None:
    lupita, (old, new), token = _lupita(town, 9_000, 12_000)
    beto = town.customer("Beto Ficticio", "5555550102", 5_000)
    [his] = town.ledger.list_open_debts(beto.id)
    town.customer("Rosa Ficticia", "5555550103", 7_000)
    town.public.dispute(token, new.id, reason="WRONG_AMOUNT")
    town.world.now += 60
    town.public.dispute(town.links.share(beto.id).token, his.id, reason="NOT_ME")
    read: list[str] = []
    original = town.ledger.list_open_debts
    town.ledger.list_open_debts = lambda customer_id: (
        read.append(customer_id) or original(customer_id)
    )

    found = town.disputes.list()

    assert [(e.customer.id, e.debt.id) for e in found.entries] == [
        (lupita.id, new.id),
        (beto.id, his.id),
    ]
    assert found.total_cents == 17_000
    assert sorted(read) == sorted([lupita.id, beto.id]), "solo lee notas de quien tiene dudas"
    view = presenters.dispute_list(found, EMPLOYEE)
    assert (view["count"], view["totalCents"]) == (2, 17_000)
    assert "phone" not in view["disputes"][0]["customer"]
    assert view["disputes"][0]["debt"]["dispute"]["reason"] == "WRONG_AMOUNT"


# --- «Se pagó por fuera» ----------------------------------------------------------------


@pytest.mark.parametrize("actor", [OWNER, EMPLOYEE], ids=["dueña", "empleado"])
def test_se_pago_por_fuera_cierra_la_nota_sin_ser_un_pago(town: Town, actor) -> None:
    lupita, (debt, other), _ = _lupita(town, 9_000, 12_000)
    town.world.now += 300

    settled = town.world.customers.settle_outside(actor, debt.id)

    assert (settled.status, settled.forgive_reason, settled.forgiven_cents) == (
        DebtStatus.FORGIVEN,
        ForgiveReason.SETTLED_OUTSIDE,
        9_000,
    )
    assert (settled.forgiven_by, settled.closed_at) == (actor.user_id, town.world.now)
    assert _state(town, lupita) == (12_000, 0, 0, 12_000)
    # No es un pago: sin comprobante, sin aviso de mostrador y fuera de lo cobrado.
    assert town.ledger.receipts == {}
    assert town.ledger.list_events(after="") == []
    day = Summaries(ledger=town.ledger, clock=lambda: town.world.now).day(OWNER)
    assert (day.collected_cents, day.collected_count, day.outstanding_cents) == (0, 0, 12_000)
    assert _code(Conflict, lambda: town.world.customers.settle_outside(actor, debt.id)) == (
        "DEBT_NOT_OPEN"
    )


def test_se_pago_por_fuera_cubre_lo_que_falta_de_una_nota_con_pagos(town: Town) -> None:
    lupita, (debt,), _ = _lupita(town, 9_000)
    town.pay_part(lupita, 4_000)

    settled = town.world.customers.settle_outside(EMPLOYEE, debt.id)

    assert (settled.paid_cents, settled.forgiven_cents) == (4_000, 5_000)
    assert _state(town, lupita) == (0, 0, 0, 0)
    assert len(town.ledger.receipts) == 1, "solo el del pago que sí pasó por CoDi"


def test_se_pago_por_fuera_no_aplica_con_un_cobro_en_curso(town: Town) -> None:
    lupita, (debt,), _ = _lupita(town, 9_000)
    town.world.charges.create(EMPLOYEE, debt_ids=[debt.id], channel="QR")

    assert _code(Conflict, lambda: town.world.customers.settle_outside(OWNER, debt.id)) == (
        "DEBT_RESERVED"
    )
    assert _state(town, lupita) == (9_000, 9_000, 0, 0)


def test_se_pago_por_fuera_resuelve_una_nota_en_duda(town: Town) -> None:
    """El cliente dijo «Ya la pagué» y la tienda le da la razón: lo decide cualquiera."""
    lupita, (debt,), token = _lupita(town, 9_000)
    town.public.dispute(token, debt.id, reason="ALREADY_PAID")

    settled = town.disputes.resolve(EMPLOYEE, debt.id, "SETTLED_OUTSIDE")

    assert settled.forgive_reason is ForgiveReason.SETTLED_OUTSIDE
    assert (settled.dispute_resolution, settled.dispute_resolved_by) == (
        DisputeResolution.SETTLED_OUTSIDE,
        EMPLOYEE.user_id,
    )
    assert _state(town, lupita) == (0, 0, 0, 0)
    assert town.ledger.receipts == {}


# --- El verificador del invariante ------------------------------------------------------


def test_el_verificador_detecta_un_saldo_en_duda_descuadrado(town: Town) -> None:
    lupita, (old, new), token = _lupita(town, 9_000, 12_000)
    town.public.dispute(token, old.id, reason="NOT_ME")
    good_customer, good_debt = town.ledger.customers[lupita.id], town.ledger.debts[old.id]
    assert town.ledger.violations() == []

    broken = {
        "en duda de más": replace(good_customer, disputed_cents=9_500),
        "cuenta de más": replace(good_customer, disputed_count=2),
        "en duda sin nota": None,
    }
    for name, customer in broken.items():
        if customer is None:
            town.ledger.debts[old.id] = good_debt.withdraw_dispute()
        else:
            town.ledger.customers[lupita.id] = customer
        assert any("duda" in problem for problem in town.ledger.violations()), name
        town.ledger.customers[lupita.id], town.ledger.debts[old.id] = good_customer, good_debt

    # Una nota en duda con algo apartado, o con disponible guardado distinto de cero.
    town.ledger.debts[old.id] = replace(good_debt, reserved_cents=1_000)
    assert any("en duda y tiene algo apartado" in p for p in town.ledger.violations())
    town.ledger.debts[old.id] = replace(good_debt, stored_available_cents=9_000)
    assert any("guardado disponible 9000" in p for p in town.ledger.violations())
    # Resuelta «sí es suya», el disponible guardado debe volver a lo que falta.
    kept = replace(good_debt.keep(by="dev-owner", at=town.world.now), stored_available_cents=0)
    town.ledger.debts[old.id] = kept
    town.ledger.customers[lupita.id] = replace(good_customer, disputed_cents=0, disputed_count=0)
    assert any("le corresponde 9000" in p for p in town.ledger.violations())
    town.ledger.debts[old.id] = replace(kept, stored_available_cents=9_000)
    assert town.ledger.violations() == []
