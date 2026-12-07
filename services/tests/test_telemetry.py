"""Métricas de operación: qué se cuenta, con qué dimensiones y sin datos personales."""

import json

import pytest

from fiado.application.ports import PaymentGatewayError
from fiado.application.telemetry import (
    LATE_PAYMENT_APPLIED,
    PAYMENT_EXCEPTION,
    PAYMENT_SETTLED,
    PEY_ERROR,
    PEY_LATENCY,
    NoTelemetry,
)
from fiado.entrypoints import bootstrap
from fiado.infrastructure.emf_telemetry import EmfTelemetry
from fiado.infrastructure.measured_pey import MeasuredPeyGateway
from tests.test_fiado_flow import EMPLOYEE, World


class Recorded:
    """Guarda lo que se midió, para afirmar sobre ello."""

    def __init__(self) -> None:
        self.counts: list[tuple[str, int, dict[str, str]]] = []
        self.durations: list[tuple[str, float, dict[str, str]]] = []

    def count(self, name: str, value: int = 1, **dimensions: str) -> None:
        self.counts.append((name, value, dimensions))

    def duration(self, name: str, milliseconds: float, **dimensions: str) -> None:
        self.durations.append((name, milliseconds, dimensions))

    def named(self, name: str) -> list[tuple[int, dict[str, str]]]:
        return [(value, dimensions) for found, value, dimensions in self.counts if found == name]


@pytest.fixture
def measured(world: World) -> Recorded:
    recorded = Recorded()
    world.recorder._telemetry = recorded
    return recorded


def _charge(world: World, cents: int = 8_000):
    customer = world.customers.register(name="Lupita Ficticia", phone="5555550101", consent=True)
    world.customers.record_debt(
        EMPLOYEE, customer_id=customer.id, concept="Abarrotes", amount_cents=cents
    )
    return world.charges.create(EMPLOYEE, customer_id=customer.id, amount_cents=cents, channel="QR")


def test_un_pago_saldado_cuenta_una_vez_con_su_origen(world: World, measured: Recorded) -> None:
    charge = _charge(world)
    payment = world.pey.pay(charge.pey_reference)

    world.deliver(payment)
    world.deliver(payment)  # pey reintenta la misma entrega: no cuenta dos veces

    assert measured.named(PAYMENT_SETTLED) == [(1, {"origin": "COUNTER"})]
    assert measured.named(LATE_PAYMENT_APPLIED) == []
    assert measured.named(PAYMENT_EXCEPTION) == []


def test_un_segundo_pago_cuenta_como_excepcion_con_su_motivo(
    world: World, measured: Recorded
) -> None:
    charge = _charge(world)
    world.deliver(world.pey.pay(charge.pey_reference))
    world.deliver(world.pey.pay(charge.pey_reference))

    assert len(measured.named(PAYMENT_SETTLED)) == 1
    [(value, dimensions)] = measured.named(PAYMENT_EXCEPTION)
    assert value == 1 and set(dimensions) == {"reason"}


def test_un_pago_tardio_aplicado_se_cuenta_aparte(world: World, measured: Recorded) -> None:
    charge = _charge(world)
    world.charges.cancel(charge.id)

    world.deliver(world.pey.pay(charge.pey_reference))

    assert measured.named(PAYMENT_SETTLED) == [(1, {"origin": "COUNTER"})]
    assert measured.named(LATE_PAYMENT_APPLIED) == [(1, {})]


def test_cada_llamada_a_pey_mide_su_latencia_y_sus_errores() -> None:
    class Pey:
        other = "sin medir"

        def create_qr(self, **kwargs):
            return "qr"

        def create_push(self, **kwargs):
            raise PaymentGatewayError("pey no respondió")

    recorded = Recorded()
    ticks = iter([10.0, 10.25, 20.0, 20.5])
    pey = MeasuredPeyGateway(Pey(), recorded, timer=lambda: next(ticks))  # type: ignore[arg-type]

    assert pey.create_qr(amount_cents=100) == "qr"
    with pytest.raises(PaymentGatewayError):
        pey.create_push(amount_cents=100)

    assert pey.other == "sin medir"
    assert recorded.durations == [
        (PEY_LATENCY, 250.0, {"operation": "create_qr"}),
        (PEY_LATENCY, 500.0, {"operation": "create_push"}),
    ]
    assert recorded.counts == [(PEY_ERROR, 1, {"operation": "create_push"})]


def test_las_metricas_salen_en_formato_emf_con_el_espacio_fiado(capsys, monkeypatch) -> None:
    monkeypatch.setenv("POWERTOOLS_SERVICE_NAME", "fiado-prueba")
    telemetry = EmfTelemetry()

    telemetry.count(PAYMENT_SETTLED, origin="PAYDAY")
    telemetry.duration(PEY_LATENCY, 12.5, operation="create_qr")

    first, second = (json.loads(line) for line in capsys.readouterr().out.splitlines())
    [definition] = first["_aws"]["CloudWatchMetrics"]
    assert definition["Namespace"] == "Fiado"
    assert definition["Dimensions"] == [["origin", "service"]]
    assert definition["Metrics"] == [{"Name": PAYMENT_SETTLED, "Unit": "Count"}]
    assert (first["origin"], first["service"], first[PAYMENT_SETTLED]) == (
        "PAYDAY",
        "fiado-prueba",
        [1.0],
    )
    assert second["_aws"]["CloudWatchMetrics"][0]["Metrics"][0]["Unit"] == "Milliseconds"


def test_en_local_no_se_registran_metricas_y_en_lambda_si(local_env, monkeypatch) -> None:
    assert isinstance(bootstrap.telemetry(), NoTelemetry)

    bootstrap.reset()
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "FiadoApi-Funcion")
    assert isinstance(bootstrap.telemetry(), EmfTelemetry)
