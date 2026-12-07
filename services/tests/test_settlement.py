"""La decisión sobre un pago: cuándo salda y cuándo va a la bandeja de excepciones."""

from dataclasses import replace

import pytest

from fiado.domain.charges import PAYMENT_GRACE_SECONDS, Allocation, Charge, ChargeStatus
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.settlement import (
    ApplyToBalance,
    BalanceApplication,
    ExceptionReason,
    Reject,
    Settle,
    apply_to_balance,
    decide,
)

NOW = 1_800_000_000
STORE = "tienda-demo"
KEY = "01LLAVEFICTICIA00000000001"
CHARGE = Charge(
    id="cobro-1",
    customer_id="cliente-1",
    allocations=(Allocation("deuda-1", 4_550), Allocation("deuda-2", 10_500)),
    amount_cents=15_050,
    channel=Channel.QR,
    created_by="dev-employee",
    created_at=NOW - 60,
    valid_until=NOW + 540,
    pey_reference="QRFICTICIO0001",
)
PAYMENT = PaymentNotification(
    transaction_id="01TXFICTICIA0000000000001",
    channel=Channel.QR,
    amount_cents=15_050,
    pey_reference="QRFICTICIO0001",
    api_key_id=KEY,
    date_paid=NOW,
    store_id=STORE,
    charge_id="cobro-1",
)


def _decide(payment=PAYMENT, charge: Charge | None = CHARGE, api_key_id: str | None = KEY):
    return decide(payment, charge, store_id=STORE, api_key_id=api_key_id, now=NOW)


def test_pago_exacto_de_un_cobro_pendiente_lo_salda() -> None:
    assert _decide() == Settle(CHARGE)


def test_pago_sin_metadata_tambien_salda_si_el_cobro_se_localizo() -> None:
    bare = replace(PAYMENT, store_id=None, charge_id=None, api_key_id=None)

    assert _decide(bare) == Settle(CHARGE)


# --- La tabla de excepciones de la especificación ----------------------------------
# Los casos "mismo webhook-id o transactionId" y "firma inválida" no llegan a esta
# decisión: los descartan la escritura condicional y el verificador de firma.
# Se prueban en test_fiado_flow.py y test_receive_pey_webhook.py.


def test_otro_pago_para_un_cobro_ya_pagado_es_pago_adicional() -> None:
    paid = CHARGE.paid(transaction_id="01TXOTRA", at=NOW - 5)

    assert _decide(charge=paid) == ApplyToBalance(paid, additional=True)


@pytest.mark.parametrize("received", [15_049, 15_051, 1, 30_100])
def test_monto_distinto_al_esperado_es_excepcion(received: int) -> None:
    decision = _decide(replace(PAYMENT, amount_cents=received))

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.AMOUNT_MISMATCH
    assert "15050" in decision.detail and str(received) in decision.detail


def test_cobro_inexistente_es_pago_sin_cobro_vigente() -> None:
    decision = _decide(charge=None)

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.NO_ACTIVE_CHARGE
    assert decision.charge_id == "cobro-1", "se conserva el chargeId de la metadata"


@pytest.mark.parametrize("status", [ChargeStatus.EXPIRED, ChargeStatus.CANCELLED])
def test_cobro_vencido_o_cancelado_es_pago_tardio(status: ChargeStatus) -> None:
    closed = CHARGE.closed(status)

    assert _decide(charge=closed) == ApplyToBalance(closed, additional=False)


@pytest.mark.parametrize(
    "charge",
    [
        CHARGE.closed(ChargeStatus.EXPIRED),
        CHARGE.closed(ChargeStatus.CANCELLED),
        CHARGE.paid(transaction_id="01TXOTRA", at=NOW - 5),
    ],
)
def test_monto_distinto_gana_sobre_el_pago_tardio_y_el_adicional(charge: Charge) -> None:
    decision = _decide(replace(PAYMENT, amount_cents=15_000), charge=charge)

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.AMOUNT_MISMATCH


def test_cobro_vencido_que_nadie_ha_soltado_se_salda_fuera_de_tiempo() -> None:
    late = replace(PAYMENT, date_paid=CHARGE.valid_until + PAYMENT_GRACE_SECONDS + 1)

    assert _decide(late) == Settle(CHARGE, late=True)


# --- Pago tardío y pago adicional: a las notas más viejas, todo o nada -------------

CUSTOMER = Customer(
    id="cliente-1",
    name="Lupita Ficticia",
    phone="5555550101",
    consent_at=NOW - 900,
    created_at=NOW - 900,
    balance_cents=20_000,
)
LATE = ApplyToBalance(CHARGE.closed(ChargeStatus.EXPIRED), additional=False)
ADDITIONAL = ApplyToBalance(CHARGE.paid(transaction_id="01TXOTRA", at=NOW - 5), additional=True)


def _note(number: int, amount: int, reserved: int = 0) -> Debt:
    return Debt(
        id=f"deuda-{number}",
        customer_id="cliente-1",
        concept=f"Nota {number}",
        amount_cents=amount,
        created_by="dev-employee",
        created_at=NOW - 1_000 + number,
        reserved_cents=reserved,
    )


def test_el_pago_tardio_se_reparte_de_la_nota_mas_vieja_a_la_mas_nueva() -> None:
    notes = [_note(2, 12_000), _note(1, 8_000)]

    applied = apply_to_balance(LATE, PAYMENT, CUSTOMER, notes)

    assert applied == BalanceApplication(
        LATE.charge, False, (Allocation("deuda-1", 8_000), Allocation("deuda-2", 7_050))
    )


def test_el_pago_adicional_no_toca_lo_que_otro_cobro_tiene_apartado() -> None:
    customer = replace(CUSTOMER, balance_cents=30_000, reserved_cents=8_000)
    notes = [_note(1, 8_000, reserved=8_000), _note(2, 22_000)]

    applied = apply_to_balance(ADDITIONAL, PAYMENT, customer, notes)

    assert isinstance(applied, BalanceApplication) and applied.additional
    assert applied.allocations == (Allocation("deuda-2", 15_050),)


@pytest.mark.parametrize("decision", [LATE, ADDITIONAL])
def test_si_el_saldo_disponible_no_alcanza_es_overpayment_y_no_se_reparte_nada(
    decision: ApplyToBalance,
) -> None:
    customer = replace(CUSTOMER, balance_cents=15_049)

    rejected = apply_to_balance(decision, PAYMENT, customer, [_note(1, 15_049)])

    assert isinstance(rejected, Reject)
    assert rejected.reason is ExceptionReason.OVERPAYMENT
    assert rejected.charge_id == "cobro-1"


def test_lo_apartado_por_un_cobro_vigente_no_cuenta_como_disponible() -> None:
    customer = replace(CUSTOMER, balance_cents=20_000, reserved_cents=10_000)

    rejected = apply_to_balance(LATE, PAYMENT, customer, [_note(1, 20_000, reserved=10_000)])

    assert isinstance(rejected, Reject) and rejected.reason is ExceptionReason.OVERPAYMENT


@pytest.mark.parametrize(
    ("decision", "reason"),
    [(LATE, ExceptionReason.NO_ACTIVE_CHARGE), (ADDITIONAL, ExceptionReason.SECOND_PAYMENT)],
)
def test_un_pago_que_necesita_mas_de_20_notas_va_a_por_revisar(
    decision: ApplyToBalance, reason: ExceptionReason
) -> None:
    notes = [_note(n, 700) for n in range(1, 23)]  # 22 notas de $7.00: $154.00

    rejected = apply_to_balance(decision, PAYMENT, CUSTOMER, notes)

    assert isinstance(rejected, Reject)
    assert rejected.reason is reason and "20 notas" in rejected.detail


def test_sin_cliente_el_pago_va_a_por_revisar() -> None:
    rejected = apply_to_balance(LATE, PAYMENT, None, [])

    assert isinstance(rejected, Reject) and rejected.reason is ExceptionReason.NO_ACTIVE_CHARGE


def test_pago_autorizado_justo_antes_de_vencer_todavia_salda() -> None:
    on_the_edge = replace(PAYMENT, date_paid=CHARGE.valid_until + PAYMENT_GRACE_SECONDS)

    assert _decide(on_the_edge) == Settle(CHARGE)


def test_api_key_ajena_es_excepcion_aunque_todo_lo_demas_coincida() -> None:
    decision = _decide(replace(PAYMENT, api_key_id="01LLAVEDEOTROFICTICIA00001"))

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.FOREIGN_API_KEY
    assert "LLAVE" not in decision.detail, "el detalle no repite identificadores de llaves"


def test_sin_api_key_configurada_o_sin_api_key_en_el_pago_no_se_compara() -> None:
    foreign = replace(PAYMENT, api_key_id="01LLAVEDEOTROFICTICIA00001")

    assert _decide(foreign, api_key_id=None) == Settle(CHARGE)
    assert _decide(replace(PAYMENT, api_key_id=None)) == Settle(CHARGE)


def test_store_id_ajeno_es_excepcion_y_manda_sobre_las_demas() -> None:
    decision = _decide(replace(PAYMENT, store_id="otra-tienda", amount_cents=1))

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.STORE_MISMATCH


def test_fecha_de_pago_en_milisegundos_se_lee_como_segundos() -> None:
    in_milliseconds = replace(PAYMENT, date_paid=NOW * 1000)

    assert in_milliseconds.date_paid_seconds == NOW
    assert _decide(in_milliseconds) == Settle(CHARGE)
