import pytest

from fiado.application.ports import ChargeMetadata, PeyGateway
from fiado.domain.payments import Channel, payment_from_transaction, payments_from_webhook_event
from fiado.infrastructure.pey_client import PeyError
from fiado.infrastructure.pey_simulator import (
    CALL_LIMIT,
    PUSH_REJECTED,
    SimulatedPeyGateway,
    UnknownSimulatedCharge,
)
from tests.fakes import FAKE_NOW

METADATA = ChargeMetadata(store_id="tienda-demo", charge_id="cobro-demo-1")


@pytest.fixture
def simulator(tmp_path) -> SimulatedPeyGateway:
    return SimulatedPeyGateway(state_path=tmp_path / "estado.json", clock=lambda: FAKE_NOW)


def _qr(simulator: PeyGateway, amount_cents: int = 15050) -> str:
    return simulator.create_qr(
        amount_cents=amount_cents, concept="Fiado", expiration_seconds=360, metadata=METADATA
    ).id


def test_crea_los_tres_canales_con_identificadores_ficticios(
    simulator: SimulatedPeyGateway,
) -> None:
    qr = simulator.create_qr(
        amount_cents=100, concept="Fiado", expiration_seconds=360, metadata=METADATA
    )
    push = simulator.create_push(
        amount_cents=100,
        phone_number="5500000000",
        concept="Fiado",
        expiration_seconds=360,
        metadata=METADATA,
    )
    link = simulator.create_payment_link(
        amount_cents=100,
        success_url="https://fiado.example/ok",
        back_url="https://fiado.example/volver",
        metadata=METADATA,
    )

    assert qr.id.startswith("SIMQR") and qr.qr_string
    assert push.transaction_id.startswith("SIMTX") and len(push.codi_id) == 20
    assert link.id.startswith("SIMLINK") and link.url.startswith("https://simulador.pey.invalid/")


def test_valida_igual_que_el_cliente_real(simulator: SimulatedPeyGateway) -> None:
    with pytest.raises(ValueError):
        simulator.create_qr(
            amount_cents=100, concept="Fiado", expiration_seconds=0, metadata=METADATA
        )
    with pytest.raises(ValueError):
        simulator.create_push(
            amount_cents=100,
            phone_number="55",
            concept="Fiado",
            expiration_seconds=360,
            metadata=METADATA,
        )


def test_el_pago_de_un_qr_produce_el_evento_que_documenta_pey(
    simulator: SimulatedPeyGateway,
) -> None:
    qr_id = _qr(simulator)

    event = simulator.pay(qr_id)
    [payment] = payments_from_webhook_event(event)

    assert event["type"] == "codi.qr.payment_received"
    assert event["metadata"]["externalMetadata"] == {
        "storeId": "tienda-demo",
        "chargeId": "cobro-demo-1",
    }
    assert (payment.amount_cents, payment.pey_reference) == (15050, qr_id)
    assert payment.charge_id == "cobro-demo-1"


def test_la_consulta_y_el_webhook_describen_el_mismo_pago(simulator: SimulatedPeyGateway) -> None:
    qr_id = _qr(simulator)
    [from_webhook] = payments_from_webhook_event(simulator.pay(qr_id))

    page = simulator.list_qr_transactions(qr_id)
    from_query = payment_from_transaction(page.items[0], channel=Channel.QR, reference=qr_id)

    assert from_query is not None
    assert from_query.transaction_id == from_webhook.transaction_id
    assert from_query.amount_cents == from_webhook.amount_cents
    assert simulator.get_transaction(from_webhook.transaction_id)["status"] == "PAID"


def test_un_qr_puede_pagarse_dos_veces_con_transacciones_distintas(
    simulator: SimulatedPeyGateway,
) -> None:
    qr_id = _qr(simulator)

    first = simulator.pay(qr_id)
    second = simulator.pay(qr_id, amount_cents=100)

    assert first["transactionId"] != second["transactionId"]
    assert len(simulator.list_qr_transactions(qr_id).items) == 2
    assert len(simulator.list_api_key_transactions().items) == 2


def test_solicitud_al_celular_pendiente_y_luego_pagada(simulator: SimulatedPeyGateway) -> None:
    push = simulator.create_push(
        amount_cents=2000,
        phone_number="5500000000",
        concept="Fiado",
        expiration_seconds=360,
        metadata=METADATA,
    )
    assert simulator.get_transaction(push.transaction_id)["status"] == "PENDING"

    event = simulator.pay(push.transaction_id)

    assert event["type"] == "codi.pn.payment_received"
    assert event["transactionId"] == push.transaction_id
    assert "codiQrId" not in event
    assert simulator.get_transaction(push.transaction_id)["status"] == "PAID"


def test_link_de_pago_parcial_y_pagado(simulator: SimulatedPeyGateway) -> None:
    link = simulator.create_payment_link(
        amount_cents=10000,
        success_url="https://fiado.example/ok",
        back_url="https://fiado.example/volver",
        metadata=METADATA,
    )
    assert simulator.get_payment_link(link.id).status == "PENDING"

    partial = simulator.pay(link.id, amount_cents=6000)
    paid = simulator.pay(link.id, amount_cents=4000)

    assert (partial["status"], partial["remainingAmount"]) == ("PARTIAL", 40.0)
    assert (paid["status"], paid["remainingAmount"]) == ("PAID", 0.0)
    assert paid["clientReferenceId"] == "cobro-demo-1"
    assert len(paid["transactions"]) == 2
    assert sum(p.amount_cents for p in payments_from_webhook_event(paid)) == 10000


def test_el_estado_se_comparte_entre_procesos_por_archivo(tmp_path) -> None:
    path = tmp_path / "estado.json"
    qr_id = _qr(SimulatedPeyGateway(state_path=path, clock=lambda: FAKE_NOW))

    other_process = SimulatedPeyGateway(state_path=path, clock=lambda: FAKE_NOW)

    assert other_process.pay(qr_id)["codiQrId"] == qr_id


def test_referencia_desconocida(simulator: SimulatedPeyGateway) -> None:
    with pytest.raises(UnknownSimulatedCharge):
        simulator.pay("SIMQRNOEXISTE")
    with pytest.raises(UnknownSimulatedCharge):
        simulator.list_qr_transactions("SIMQRNOEXISTE")


def test_rechazo_de_la_solicitud_al_celular_falla_una_vez(simulator: SimulatedPeyGateway) -> None:
    simulator.arm(PUSH_REJECTED)
    push = {
        "amount_cents": 5_000,
        "phone_number": "5555550101",
        "concept": "Abono a fiado",
        "expiration_seconds": 600,
        "metadata": ChargeMetadata(store_id="tienda-demo", charge_id="cobro-ficticio-1"),
    }
    assert _qr(simulator), "el rechazo es solo de la solicitud al celular"

    with pytest.raises(PeyError) as caught:
        simulator.create_push(**push)

    assert (caught.value.status, caught.value.error_type) == (422, "PUSH_REJECTED")
    assert not caught.value.retryable
    assert simulator.create_push(**push).transaction_id, "la siguiente ya pasa"


def test_limite_de_llamadas_falla_las_veces_pedidas_y_se_puede_quitar(
    simulator: SimulatedPeyGateway, tmp_path
) -> None:
    qr = _qr(simulator)
    simulator.arm(CALL_LIMIT, 2)
    other_process = SimulatedPeyGateway(state_path=tmp_path / "estado.json", clock=lambda: 0)

    for call in (lambda: _qr(other_process), lambda: simulator.list_qr_transactions(qr)):
        with pytest.raises(PeyError) as caught:
            call()
        assert (caught.value.status, caught.value.error_type) == (429, "CALL_LIMIT_REACHED")
    assert _qr(simulator)

    simulator.arm(CALL_LIMIT, 3)
    simulator.arm(CALL_LIMIT, 0)
    assert _qr(simulator)
    with pytest.raises(ValueError):
        simulator.arm("falla-inventada")
