"""Pagar desde su celular: el cobro que el cliente crea con su enlace.

Todo en memoria, con el simulador de pey. El recorrido por HTTP con DynamoDB
Local está en tests/e2e/test_pagar_api.py.
"""

from dataclasses import replace

import pytest

from fiado.application.ports import PaymentGatewayError
from fiado.application.rate_limits import CHARGE_CHECKS, NEW_CHARGES, NEW_CHARGES_PER_DAY
from fiado.domain.charges import (
    PAYMENT_GRACE_SECONDS,
    ChargeKind,
    ChargeOrigin,
    ChargeStatus,
    CustomerChargePending,
)
from fiado.domain.errors import Conflict, NotFound, TooManyRequests, ValidationError
from fiado.domain.payments import Channel
from fiado.entrypoints import presenters
from fiado.infrastructure.pey_simulator import CALL_LIMIT, PUSH_REJECTED
from tests.test_fiado_flow import EMPLOYEE
from tests.test_public_account import Shop


@pytest.fixture
def shop(world) -> Shop:
    return Shop(world)


def _lupita(shop: Shop, *amounts: int):
    customer = shop.customer("Lupita Ficticia", "5555550101", *amounts)
    return customer, shop.links.share(customer.id).token


def _customer(shop: Shop, customer):
    return shop.ledger.customers[customer.id]


# --- Crear y pagar ---------------------------------------------------------------------


def test_el_cliente_paga_una_parte_y_queda_libre_para_pagar_otra(shop: Shop) -> None:
    lupita, token = _lupita(shop, 8_000, 12_000)

    own = shop.public.pay(token, channel="PUSH", amount_cents=10_000)

    charge = own.charge
    assert (charge.origin, charge.kind, charge.channel) == (
        ChargeOrigin.CUSTOMER,
        ChargeKind.PARTIAL,
        Channel.PUSH,
    )
    assert charge.created_by == f"customer:{lupita.id}" and own.phone_last4 == "0101"
    assert [(a.debt_id, a.cents) for a in charge.allocations][0][1] == 8_000, "primero la vieja"
    assert _customer(shop, lupita).customer_charge_id == charge.id
    assert shop.public.account(token).own_charge.id == charge.id

    shop.world.deliver(shop.world.pey.pay(charge.pey_reference))

    paid = shop.public.charge(token, charge.id).charge
    assert paid.status is ChargeStatus.PAID and paid.receipt_id
    after = _customer(shop, lupita)
    assert (after.balance_cents, after.reserved_cents, after.customer_charge_id) == (
        10_000,
        0,
        None,
    )
    [event] = shop.ledger.list_events(after="")
    assert (event.type, event.origin, event.amount_cents) == ("CHARGE_PAID", "CUSTOMER", 10_000)
    receipt = shop.ledger.receipts[paid.receipt_id]
    assert receipt.origin is ChargeOrigin.CUSTOMER
    # Ya puede crear otro.
    assert shop.public.pay(token, channel="QR", everything=True).charge.amount_cents == 10_000


def test_pagar_todo_cubre_lo_disponible_sin_minimo(shop: Shop) -> None:
    lupita, token = _lupita(shop, 500)

    own = shop.public.pay(token, channel="QR", everything=True)

    assert (own.charge.amount_cents, own.charge.kind) == (500, ChargeKind.FULL)
    assert own.charge.qr_string
    view = presenters.own_charge(own)
    assert view["qrString"] and view["phoneLast4"] == "0101"
    for hidden in ("customerId", "allocations", "debtIds", "createdBy"):
        assert hidden not in view


@pytest.mark.parametrize(
    ("request_", "code"),
    [
        ({"channel": "LINK", "everything": True}, "INVALID_CHANNEL"),
        ({"channel": "PUSH"}, "INVALID_CHARGE_TARGET"),
        ({"channel": "PUSH", "everything": True, "amount_cents": 5_000}, "INVALID_CHARGE_TARGET"),
        ({"channel": "PUSH", "amount_cents": "5000"}, "INVALID_AMOUNT"),
        ({"channel": "PUSH", "amount_cents": 0}, "INVALID_AMOUNT"),
        ({"channel": "PUSH", "amount_cents": 500}, "AMOUNT_BELOW_MINIMUM"),
        ({"channel": "PUSH", "amount_cents": 20_001}, "AMOUNT_ABOVE_AVAILABLE"),
    ],
)
def test_lo_que_no_se_puede_pedir(shop: Shop, request_: dict, code: str) -> None:
    _, token = _lupita(shop, 20_000)

    with pytest.raises(ValidationError) as caught:
        shop.public.pay(token, **request_)

    assert caught.value.code == code
    assert shop.ledger.charges == {}


def test_respeta_el_abono_minimo_que_fijo_el_negocio(shop: Shop) -> None:
    from tests.test_fiado_flow import OWNER

    _, token = _lupita(shop, 20_000)
    shop.settings.update(OWNER, public_account_enabled=None, min_partial_cents=5_000)
    shop.world.charges._settings = replace(
        shop.world.charges._settings, min_partial_cents=shop.settings.min_partial_cents
    )

    with pytest.raises(ValidationError) as caught:
        shop.public.pay(token, channel="QR", amount_cents=4_999)

    assert caught.value.code == "AMOUNT_BELOW_MINIMUM"
    assert shop.public.account(token).min_partial_cents == 5_000


# --- Uno a la vez ----------------------------------------------------------------------


def test_pedir_lo_mismo_devuelve_el_cobro_en_curso(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    first = shop.public.pay(token, channel="PUSH", amount_cents=5_000).charge

    again = shop.public.pay(token, channel="PUSH", amount_cents=5_000).charge

    assert again.id == first.id and len(shop.ledger.charges) == 1
    assert _customer(shop, lupita).reserved_cents == 5_000


def test_pedir_otra_cosa_falla_con_el_cobro_en_curso_y_cancelar_lo_suelta(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    first = shop.public.pay(token, channel="PUSH", amount_cents=5_000).charge

    for other in (
        {"channel": "QR", "amount_cents": 5_000},
        {"channel": "PUSH", "everything": True},
    ):
        with pytest.raises(CustomerChargePending) as caught:
            shop.public.pay(token, **other)
        assert caught.value.code == "CHARGE_PENDING" and caught.value.charge.id == first.id

    cancelled = shop.public.cancel_charge(token, first.id).charge
    assert cancelled.status is ChargeStatus.CANCELLED
    assert shop.public.cancel_charge(token, first.id).charge.status is ChargeStatus.CANCELLED
    after = _customer(shop, lupita)
    assert (after.reserved_cents, after.customer_charge_id) == (0, None)
    assert shop.public.pay(token, channel="QR", amount_cents=5_000).charge.id != first.id


def test_el_cobro_de_la_tienda_no_estorba_pero_baja_lo_disponible(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    counter = shop.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=15_000, channel="QR"
    )

    account = shop.public.account(token)
    assert account.customer.available_cents == 5_000 and account.own_charge is None
    with pytest.raises(ValidationError) as caught:
        shop.public.pay(token, channel="QR", amount_cents=6_000)
    assert caught.value.code == "AMOUNT_ABOVE_AVAILABLE"

    own = shop.public.pay(token, channel="QR", everything=True).charge
    assert own.amount_cents == 5_000
    # El cliente no cancela el cobro de la tienda; la tienda sí puede tener el suyo a la vez.
    with pytest.raises(Conflict) as refused:
        shop.public.cancel_charge(token, counter.id)
    assert refused.value.code == "STORE_CHARGE"
    assert shop.ledger.charges[counter.id].status is ChargeStatus.PENDING


def test_sin_nada_disponible_no_hay_cobro(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    shop.world.charges.create(EMPLOYEE, customer_id=lupita.id, amount_cents=20_000, channel="QR")

    with pytest.raises(Conflict) as caught:
        shop.public.pay(token, channel="QR", everything=True)

    assert caught.value.code == "NOTHING_AVAILABLE"


def test_doble_toque_con_la_misma_clave_no_crea_dos_ni_gasta_el_limite(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    key = "clave-ficticia-0001"

    first = shop.public.pay(token, channel="QR", amount_cents=5_000, idempotency_key=key).charge
    second = shop.public.pay(token, channel="QR", amount_cents=5_000, idempotency_key=key).charge

    assert first.id == second.id
    hits = [n for (subject, action, _), n in shop.ledger.hits.items() if action == "charge"]
    assert hits == [1]
    # La clave de otro cliente no revela su cobro.
    chuy = shop.customer("Chuy Inventado", "5555550199", 9_000)
    with pytest.raises(ValidationError) as caught:
        shop.public.pay(
            shop.links.share(chuy.id).token, channel="QR", everything=True, idempotency_key=key
        )
    assert caught.value.code == "INVALID_IDEMPOTENCY_KEY"


# --- Vigencia --------------------------------------------------------------------------


def test_al_vencer_se_suelta_y_puede_intentar_de_nuevo(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    first = shop.public.pay(token, channel="PUSH", amount_cents=5_000).charge
    assert first.valid_until - first.created_at == 600

    shop.world.now = first.valid_until + PAYMENT_GRACE_SECONDS + 1

    assert shop.public.charge(token, first.id).charge.status is ChargeStatus.EXPIRED
    after = _customer(shop, lupita)
    assert (after.reserved_cents, after.customer_charge_id) == (0, None)
    retry = shop.public.pay(token, channel="PUSH", amount_cents=5_000).charge
    assert retry.id != first.id and retry.status is ChargeStatus.PENDING


def test_crear_otro_suelta_primero_el_suyo_ya_vencido(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    first = shop.public.pay(token, channel="PUSH", everything=True).charge
    shop.world.now = first.valid_until + PAYMENT_GRACE_SECONDS + 1

    # Sin pasar por la consulta: pide otra cosa y el vencido no lo detiene.
    second = shop.public.pay(token, channel="QR", amount_cents=7_000).charge

    assert shop.ledger.charges[first.id].status is ChargeStatus.EXPIRED
    assert _customer(shop, lupita).customer_charge_id == second.id


def test_mi_cuenta_suelta_los_cobros_vencidos_antes_de_decir_lo_disponible(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    counter = shop.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=15_000, channel="QR"
    )
    shop.world.now = counter.valid_until + PAYMENT_GRACE_SECONDS + 1

    account = shop.public.account(token)

    assert account.customer.available_cents == 20_000 and account.pending_charges == []


def test_pago_tardio_de_su_cobro_vencido_aun_sin_soltar_lo_salda(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    charge = shop.public.pay(token, channel="QR", amount_cents=5_000).charge
    shop.world.now = charge.valid_until + PAYMENT_GRACE_SECONDS + 1

    shop.world.deliver(shop.world.pey.pay(charge.pey_reference))

    after = _customer(shop, lupita)
    assert (after.balance_cents, after.reserved_cents, after.customer_charge_id) == (
        15_000,
        0,
        None,
    )


# --- Solo lo suyo ----------------------------------------------------------------------


def test_el_cobro_de_otro_cliente_no_existe_para_el(shop: Shop) -> None:
    _, token = _lupita(shop, 20_000)
    chuy = shop.customer("Chuy Inventado", "5555550199", 9_000)
    theirs = shop.public.pay(shop.links.share(chuy.id).token, channel="QR", everything=True).charge

    for call in (shop.public.charge, shop.public.verify_charge, shop.public.cancel_charge):
        for charge_id in (theirs.id, "noexiste", "../x", ""):
            with pytest.raises(NotFound) as caught:
                call(token, charge_id)
            assert caught.value.code == "CHARGE_NOT_FOUND"
    assert shop.ledger.charges[theirs.id].status is ChargeStatus.PENDING


def test_un_enlace_anulado_ya_no_paga(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    shop.links.rotate(lupita.id)

    with pytest.raises(NotFound) as caught:
        shop.public.pay(token, channel="QR", everything=True)

    assert caught.value.code == "LINK_INVALID" and shop.ledger.charges == {}


# --- «Ya pagué, revisar» ---------------------------------------------------------------


def test_ya_pague_revisar_encuentra_el_pago_sin_aviso(shop: Shop) -> None:
    lupita, token = _lupita(shop, 20_000)
    charge = shop.public.pay(token, channel="QR", amount_cents=5_000).charge
    assert shop.public.verify_charge(token, charge.id).charge.status is ChargeStatus.PENDING

    shop.world.pey.pay(charge.pey_reference)  # pagó, pero el aviso no llegó

    checked = shop.public.verify_charge(token, charge.id).charge
    assert checked.status is ChargeStatus.PAID and checked.receipt_id
    assert _customer(shop, lupita).balance_cents == 15_000


# --- Límites ---------------------------------------------------------------------------


def test_cinco_cobros_nuevos_cada_diez_minutos(shop: Shop) -> None:
    _, token = _lupita(shop, 90_000)
    for _ in range(NEW_CHARGES.max_calls):
        charge = shop.public.pay(token, channel="QR", amount_cents=5_000).charge
        shop.public.cancel_charge(token, charge.id)

    with pytest.raises(TooManyRequests) as caught:
        shop.public.pay(token, channel="QR", amount_cents=5_000)

    assert 0 < caught.value.retry_after <= NEW_CHARGES.window_seconds
    assert len(shop.ledger.charges) == NEW_CHARGES.max_calls
    shop.world.now += NEW_CHARGES.window_seconds
    assert shop.public.pay(token, channel="QR", amount_cents=5_000).charge


def test_veinte_cobros_nuevos_al_dia(shop: Shop) -> None:
    _, token = _lupita(shop, 90_000)
    shop.world.now -= shop.world.now % NEW_CHARGES_PER_DAY.window_seconds  # inicio de la ventana
    for n in range(NEW_CHARGES_PER_DAY.max_calls):
        if n and n % NEW_CHARGES.max_calls == 0:
            shop.world.now += NEW_CHARGES.window_seconds
        charge = shop.public.pay(token, channel="QR", amount_cents=5_000).charge
        shop.public.cancel_charge(token, charge.id)
    shop.world.now += NEW_CHARGES.window_seconds

    with pytest.raises(TooManyRequests) as caught:
        shop.public.pay(token, channel="QR", amount_cents=5_000)

    assert caught.value.retry_after > NEW_CHARGES.window_seconds


def test_diez_revisiones_cada_diez_minutos(shop: Shop) -> None:
    _, token = _lupita(shop, 20_000)
    charge = shop.public.pay(token, channel="QR", amount_cents=5_000).charge
    for _ in range(CHARGE_CHECKS.max_calls):
        shop.public.verify_charge(token, charge.id)

    with pytest.raises(TooManyRequests):
        shop.public.verify_charge(token, charge.id)

    assert shop.public.charge(token, charge.id).charge.status is ChargeStatus.PENDING


# --- Cuando pey falla ------------------------------------------------------------------


@pytest.mark.parametrize(("fault", "status"), [(PUSH_REJECTED, 422), (CALL_LIMIT, 429)])
def test_si_pey_rechaza_se_suelta_lo_apartado_y_puede_usar_el_codigo(
    shop: Shop, fault: str, status: int
) -> None:
    lupita, token = _lupita(shop, 20_000)
    shop.world.pey.arm(fault)

    with pytest.raises(PaymentGatewayError) as caught:
        shop.public.pay(token, channel="PUSH", amount_cents=5_000)

    assert caught.value.status == status
    after = _customer(shop, lupita)
    assert (after.reserved_cents, after.customer_charge_id) == (0, None)
    [failed] = shop.ledger.charges.values()
    assert failed.status is ChargeStatus.CANCELLED
    # La falla era de una sola llamada: con código QR sí sale.
    assert shop.public.pay(token, channel="QR", amount_cents=5_000).charge.qr_string
