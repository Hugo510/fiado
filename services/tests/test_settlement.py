"""La decisión sobre un pago: cuándo salda y cuándo va a la bandeja de excepciones."""

from dataclasses import replace

import pytest

from fiado.domain.charges import PAYMENT_GRACE_SECONDS, Allocation, Charge, ChargeStatus
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.settlement import ExceptionReason, Reject, Settle, decide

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


def test_otro_pago_para_un_cobro_ya_pagado_es_segundo_pago() -> None:
    paid = CHARGE.paid(transaction_id="01TXOTRA", at=NOW - 5)

    decision = _decide(charge=paid)

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.SECOND_PAYMENT
    assert decision.charge_id == "cobro-1"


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
def test_cobro_vencido_o_cancelado_es_pago_sin_cobro_vigente(status: ChargeStatus) -> None:
    decision = _decide(charge=CHARGE.closed(status))

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.NO_ACTIVE_CHARGE


def test_cobro_pendiente_pero_fuera_de_vigencia_es_pago_sin_cobro_vigente() -> None:
    late = replace(PAYMENT, date_paid=CHARGE.valid_until + PAYMENT_GRACE_SECONDS + 1)

    decision = _decide(late)

    assert isinstance(decision, Reject)
    assert decision.reason is ExceptionReason.NO_ACTIVE_CHARGE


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
