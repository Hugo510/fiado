"""Anotar, cobrar y saldar de punta a punta, y los seis casos de la tabla de excepciones.

Los casos de uso corren sobre la libreta en memoria; pey es el simulador y cada
aviso entra firmado por el mismo camino que en producción.
"""

from dataclasses import replace

import pytest

from fiado.application.charges import Charges, ChargeSettings
from fiado.application.customers import Customers
from fiado.application.exceptions import Exceptions
from fiado.application.ports import PaymentGatewayError, PaymentSource
from fiado.application.receive_pey_webhook import WebhookStatus
from fiado.application.summary import Summaries
from fiado.application.verify_payment import VerifyPeyPayment
from fiado.domain.charges import PAYMENT_GRACE_SECONDS, ChargeStatus
from fiado.domain.debts import DebtStatus
from fiado.domain.errors import Conflict, Forbidden, NotFound, ValidationError
from fiado.domain.roles import Actor, Role
from fiado.infrastructure.pey_simulator import SIMULATED_API_KEY_ID, SimulatedPeyGateway
from tests.fakes import (
    DEFAULT_STORE,
    FAKE_NOW,
    InMemoryPaymentInbox,
    paid_events,
    recorder,
    signed_request,
    webhook_use_case,
)

OWNER = Actor("dev-owner", Role.OWNER)
EMPLOYEE = Actor("dev-employee", Role.EMPLOYEE)


class World:
    """El negocio de la prueba: libreta, simulador de pey y reloj que se puede mover."""

    def __init__(self, tmp_path) -> None:
        self.now = FAKE_NOW
        self.inbox = InMemoryPaymentInbox()
        self.ledger = self.inbox.ledger
        self.pey = SimulatedPeyGateway(state_path=tmp_path / "pey.json", clock=lambda: self.now)
        self.pey_failure: Exception | None = None
        self._ids = iter(f"id-{n:03d}" for n in range(1, 1000))
        self.recorder = replace_clock(
            recorder(self.inbox, api_key_id=SIMULATED_API_KEY_ID), lambda: self.now
        )
        self.customers = Customers(
            ledger=self.ledger, clock=lambda: self.now, new_id=lambda: next(self._ids)
        )
        self.charges = Charges(
            ledger=self.ledger,
            pey=self._gateway,
            verifier=lambda: VerifyPeyPayment(
                pey=self.pey, recorder=self.recorder, sleep=lambda _: None
            ),
            settings=ChargeSettings(
                store_id=DEFAULT_STORE,
                bank_account_id=lambda: None,
                web_url="https://fiado.example",
            ),
            clock=lambda: self.now,
            new_id=lambda: next(self._ids),
        )
        self.webhook = webhook_use_case(self.inbox)
        self.webhook._recorder = self.recorder
        self._deliveries = iter(f"msg_ficticio_{n:04d}" for n in range(1, 1000))

    def _gateway(self):
        if self.pey_failure:
            raise self.pey_failure
        return self.pey

    def customer_with_debts(self, *amounts: int):
        customer = self.customers.register(name="Lupita Ficticia", phone="5555550101", consent=True)
        debts = [
            self.customers.record_debt(
                EMPLOYEE, customer_id=customer.id, concept=f"Nota {n}", amount_cents=amount
            )
            for n, amount in enumerate(amounts, start=1)
        ]
        return customer, debts

    def charge(self, debts, channel: str = "QR", key: str | None = None):
        return self.charges.create(
            EMPLOYEE, debt_ids=[d.id for d in debts], channel=channel, idempotency_key=key
        )

    def deliver(self, event: dict, webhook_id: str | None = None):
        body, headers = signed_request(event, webhook_id=webhook_id or next(self._deliveries))
        return self.webhook.execute(body=body, headers=headers)

    def balance(self, customer) -> int:
        return self.ledger.customers[customer.id].balance_cents

    def reserved(self, debts) -> list[int]:
        return [self.ledger.debts[d.id].reserved_cents for d in debts]

    def statuses(self, debts) -> list[DebtStatus]:
        return [self.ledger.debts[d.id].status for d in debts]


def replace_clock(use_case, clock):
    use_case._clock = clock
    return use_case


# --- El camino feliz ---------------------------------------------------------------


@pytest.mark.parametrize("channel", ["QR", "PUSH", "LINK"])
def test_anotar_cobrar_y_saldar_por_los_tres_canales(world: World, channel: str) -> None:
    customer, debts = world.customer_with_debts(4_550, 10_500)
    assert world.balance(customer) == 15_050

    charge = world.charge(debts, channel)
    assert (charge.status, charge.amount_cents) == (ChargeStatus.PENDING, 15_050)
    assert charge.pey_reference and world.reserved(debts) == [4_550, 10_500]
    assert world.statuses(debts) == [DebtStatus.OPEN] * 2
    assert bool(charge.qr_string) is (channel == "QR")
    assert bool(charge.link_url) is (channel == "LINK")
    assert world.balance(customer) == 15_050, "cobrar no cambia el saldo; pagar sí"

    result = world.deliver(world.pey.pay(charge.pey_reference))

    assert result.status is WebhookStatus.RECORDED
    paid = world.charges.get(charge.id)
    assert (paid.status, paid.paid_at, paid.transaction_id) == (
        ChargeStatus.PAID,
        FAKE_NOW,
        result.recorded[0],
    )
    assert world.statuses(debts) == [DebtStatus.PAID] * 2
    assert world.balance(customer) == 0
    assert world.inbox.exceptions == []
    [event] = world.ledger.list_events(after="")
    assert (event.type, event.customer_name, event.charge_id, event.amount_cents) == (
        "CHARGE_PAID",
        "Lupita Ficticia",
        charge.id,
        15_050,
    )


def test_un_cobro_puede_cubrir_solo_algunas_deudas_y_el_saldo_baja_por_ellas(world: World) -> None:
    customer, debts = world.customer_with_debts(1_000, 2_000, 3_000)
    charge = world.charge(debts[:2])

    world.deliver(world.pey.pay(charge.pey_reference))

    assert world.statuses(debts) == [DebtStatus.PAID, DebtStatus.PAID, DebtStatus.OPEN]
    assert world.balance(customer) == 3_000


def test_sin_webhook_verificar_pago_salda_por_el_mismo_camino(world: World) -> None:
    customer, debts = world.customer_with_debts(2_500)
    charge = world.charge(debts)
    world.pey.pay(charge.pey_reference)  # pagado en pey; el aviso nunca llegó

    assert world.charges.verify(charge.id).status is ChargeStatus.PAID
    assert world.balance(customer) == 0
    assert list(world.inbox.sources.values()) == [PaymentSource.RECONCILIATION]

    # Verificar otra vez, o que el aviso llegue tarde, no cambia nada.
    assert world.charges.verify(charge.id).status is ChargeStatus.PAID
    late = world.deliver(world.pey.webhook_event(charge.pey_reference))
    assert late.status is WebhookStatus.DUPLICATE
    assert world.balance(customer) == 0 and len(paid_events(world.ledger)) == 1


def test_verificar_un_cobro_sin_pago_lo_deja_pendiente(world: World) -> None:
    _, debts = world.customer_with_debts(2_500)
    charge = world.charge(debts)

    assert world.charges.verify(charge.id).status is ChargeStatus.PENDING


# --- Caso 1: mismo webhook-id o mismo transactionId ---------------------------------


def test_caso_1_mismo_webhook_id_o_mismo_transaction_id_no_tienen_efecto(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    event = world.pey.pay(charge.pey_reference)

    first = world.deliver(event, webhook_id="msg_ficticio_a")
    same_delivery = world.deliver(event, webhook_id="msg_ficticio_a")
    same_transaction = world.deliver(event, webhook_id="msg_ficticio_b")

    assert first.status is WebhookStatus.RECORDED
    assert same_delivery.status is WebhookStatus.DUPLICATE
    assert same_transaction.status is WebhookStatus.DUPLICATE
    assert len(world.inbox.payments) == 1 and world.inbox.exceptions == []
    assert world.balance(customer) == 0, "el saldo bajó una sola vez"
    assert len(paid_events(world.ledger)) == 1, "un solo aviso en mostrador"


# --- Caso 2: otro transactionId para un cobro ya pagado ----------------------------


def test_caso_2_segundo_pago_mayor_a_lo_disponible_abre_excepcion_y_ninguna_deuda_cambia(
    world: World,
) -> None:
    customer, debts = world.customer_with_debts(5_000)
    other_customer_debt = world.customers.record_debt(
        EMPLOYEE, customer_id=customer.id, concept="Otra nota", amount_cents=700
    )
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))

    second = world.deliver(world.pey.pay(charge.pey_reference))  # el mismo QR, pagado otra vez

    assert second.status is WebhookStatus.RECORDED, "el dinero llegó: el pago se guarda"
    assert len(world.inbox.payments) == 2
    [(_, subject, note)] = world.inbox.exceptions
    assert note.reason.value == "OVERPAYMENT", "debe $7.00 y llegaron otros $50.00"
    assert (subject, note.charge_id) == (second.recorded[0], charge.id)
    assert world.statuses([*debts, other_customer_debt]) == [DebtStatus.PAID, DebtStatus.OPEN]
    assert world.balance(customer) == 700
    assert world.charges.get(charge.id).transaction_id != second.recorded[0]
    assert len(paid_events(world.ledger)) == 1


def test_caso_2_dos_pagos_del_mismo_cobro_en_un_solo_aviso(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts, "LINK")
    world.pey.pay(charge.pey_reference)
    event = world.pey.pay(charge.pey_reference)  # el link reporta sus dos transacciones

    result = world.deliver(event)

    assert len(result.recorded) == 2
    assert world.inbox.reasons() == ["OVERPAYMENT"], "el segundo ya no tiene a qué aplicarse"
    assert world.balance(customer) == 0
    assert len(world.ledger.receipts) == 1


def test_caso_2_dos_pagos_del_mismo_cobro_en_un_solo_aviso_y_el_segundo_alcanza(
    world: World,
) -> None:
    """Cada pago del aviso se decide sobre lo que dejó el anterior."""
    customer, debts = world.customer_with_debts(5_000, 6_000)
    charge = world.charge(debts[:1], "LINK")
    world.pey.pay(charge.pey_reference)
    event = world.pey.pay(charge.pey_reference)

    result = world.deliver(event)

    assert len(result.recorded) == 2 and world.inbox.reasons() == []
    assert world.balance(customer) == 1_000
    first, second = sorted(world.ledger.receipts.values(), key=lambda r: r.id)
    assert (first.applied_as.value, second.applied_as.value) == ("CHARGE", "ADDITIONAL")
    assert world.ledger.violations() == []


# --- Caso 3: monto distinto al esperado --------------------------------------------


@pytest.mark.parametrize("received", [4_999, 5_100])
def test_caso_3_monto_distinto_se_guarda_y_el_cobro_sigue_pendiente(
    world: World, received: int
) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)

    result = world.deliver(world.pey.pay(charge.pey_reference, amount_cents=received))

    assert result.status is WebhookStatus.RECORDED
    assert world.inbox.amounts() == {result.recorded[0]: received}
    assert world.inbox.reasons() == ["AMOUNT_MISMATCH"]
    assert world.charges.get(charge.id).status is ChargeStatus.PENDING
    assert world.reserved(debts) == [5_000]
    assert world.balance(customer) == 5_000 and paid_events(world.ledger) == []

    # El cobro sigue vivo: el pago correcto todavía lo salda.
    world.deliver(world.pey.pay(charge.pey_reference))
    assert world.charges.get(charge.id).status is ChargeStatus.PAID
    assert world.balance(customer) == 0


# --- Caso 4: cobro inexistente, vencido o cancelado --------------------------------


def test_caso_4_cobro_inexistente(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    event = world.pey.pay(charge.pey_reference)
    event["codiQrId"] = "QRQUENADIECREO0001"
    event["metadata"]["externalMetadata"]["chargeId"] = "cobro-que-no-existe"

    result = world.deliver(event)

    assert result.status is WebhookStatus.RECORDED
    assert world.inbox.reasons() == ["NO_ACTIVE_CHARGE"]
    assert world.charges.get(charge.id).status is ChargeStatus.PENDING
    assert world.balance(customer) == 5_000


def test_caso_4_la_metadata_sola_no_basta_para_saldar_un_cobro(world: World) -> None:
    """Un aviso que nombra un cobro real pero con otra referencia de pey no lo salda."""
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    event = world.pey.pay(charge.pey_reference)
    event["codiQrId"] = "QRQUENADIECREO0001"  # la metadata sí trae el chargeId correcto

    world.deliver(event)

    assert world.inbox.reasons() == ["NO_ACTIVE_CHARGE"]
    assert world.balance(customer) == 5_000


def test_caso_4_cobro_vencido(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    world.now = charge.valid_until + 121

    assert world.charges.get(charge.id).status is ChargeStatus.EXPIRED
    assert world.statuses(debts) == [DebtStatus.OPEN], "la deuda vuelve a estar abierta"

    result = world.deliver(world.pey.pay(charge.pey_reference))

    assert result.status is WebhookStatus.RECORDED
    assert world.inbox.reasons() == [], "pago tardío: su saldo alcanza y se aplica"
    assert world.statuses(debts) == [DebtStatus.PAID]
    assert world.balance(customer) == 0
    [receipt] = world.ledger.receipts.values()
    assert (receipt.applied_as.value, receipt.late) == ("LATE", True)
    assert world.charges.get(charge.id).status is ChargeStatus.EXPIRED, "su cobro no cambia"
    assert world.ledger.events[-1].type == "LATE_PAYMENT_APPLIED"


def test_caso_4_pago_de_un_cobro_vencido_que_nadie_ha_soltado_lo_salda_fuera_de_tiempo(
    world: World,
) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    world.now = charge.valid_until + 121

    world.deliver(world.pey.pay(charge.pey_reference))

    assert world.inbox.reasons() == []
    assert world.balance(customer) == 0
    assert world.ledger.charges[charge.id].status is ChargeStatus.PAID
    [receipt] = world.ledger.receipts.values()
    assert (receipt.applied_as.value, receipt.late) == ("CHARGE", True)
    assert world.ledger.violations() == []


def test_caso_4_cobro_cancelado_porque_pey_fallo_al_crearlo(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    world.pey_failure = PaymentGatewayError("pey no respondió")

    with pytest.raises(PaymentGatewayError):
        world.charge(debts)

    [cancelled] = world.ledger.charges.values()
    assert cancelled.status is ChargeStatus.CANCELLED
    assert world.statuses(debts) == [DebtStatus.OPEN], "las deudas se sueltan"
    assert world.balance(customer) == 5_000

    world.pey_failure = None
    assert world.charge(debts).status is ChargeStatus.PENDING, "se puede volver a cobrar"


# --- Caso 5: apiKeyId que no corresponde -------------------------------------------


def test_caso_5_api_key_ajena_se_registra_como_excepcion_y_no_salda(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    event = world.pey.pay(charge.pey_reference)
    event["apiKeyId"] = "01LLAVEDEOTROFICTICIA00001"

    result = world.deliver(event)

    assert result.status is WebhookStatus.RECORDED
    assert world.inbox.reasons() == ["FOREIGN_API_KEY"]
    assert world.charges.get(charge.id).status is ChargeStatus.PENDING
    assert world.reserved(debts) == [5_000]
    assert world.balance(customer) == 5_000 and paid_events(world.ledger) == []


# --- Caso 6: firma inválida --------------------------------------------------------


def test_caso_6_firma_invalida_se_rechaza_sin_guardar_nada(world: World) -> None:
    customer, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    body, headers = signed_request(world.pey.pay(charge.pey_reference))
    headers["webhook-signature"] = "v1,Zm9vYmFyZmljdGljaW8="

    result = world.webhook.execute(body=body, headers=headers)

    assert result.status is WebhookStatus.INVALID_SIGNATURE
    assert world.inbox.payments == {} and world.inbox.deliveries == {}
    assert world.inbox.exceptions == []
    assert world.charges.get(charge.id).status is ChargeStatus.PENDING
    assert world.balance(customer) == 5_000


# --- Cobros: doble toque, deudas tomadas y vigencia --------------------------------


def test_doble_toque_con_la_misma_clave_devuelve_el_mismo_cobro(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)

    first = world.charge(debts, key="toque-ficticio-0001")
    second = world.charge(debts, key="toque-ficticio-0001")

    assert second.id == first.id and second.pey_reference == first.pey_reference
    assert len(world.ledger.charges) == 1


def test_una_deuda_en_cobro_no_admite_otro_cobro_hasta_que_el_primero_vence(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)
    first = world.charge(debts)

    with pytest.raises(Conflict) as error:
        world.charge(debts)
    assert error.value.code == "DEBT_NOT_OPEN"

    world.now = first.valid_until + 121
    second = world.charge(debts)

    assert world.ledger.charges[first.id].status is ChargeStatus.EXPIRED
    assert second.status is ChargeStatus.PENDING
    assert second.debt_ids == (debts[0].id,) and world.reserved(debts) == [5_000]


def test_cobro_con_datos_invalidos(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)
    cases = [
        (dict(debt_ids=[debts[0].id], channel="EFECTIVO"), ValidationError, "INVALID_CHANNEL"),
        (dict(debt_ids=[], channel="QR"), ValidationError, "NO_DEBTS"),
        (dict(debt_ids="deuda", channel="QR"), ValidationError, "NO_DEBTS"),
        (dict(debt_ids=["no-existe"], channel="QR"), NotFound, "DEBT_NOT_FOUND"),
        (
            dict(debt_ids=[debts[0].id], channel="QR", idempotency_key="corta"),
            ValidationError,
            "INVALID_IDEMPOTENCY_KEY",
        ),
    ]
    for arguments, kind, code in cases:
        with pytest.raises(kind) as error:
            world.charges.create(EMPLOYEE, **arguments)
        assert error.value.code == code
    assert world.ledger.charges == {}


def test_link_sin_direccion_del_sitio_no_esta_disponible(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)
    world.charges._settings = replace(world.charges._settings, web_url=None)

    with pytest.raises(Conflict) as error:
        world.charge(debts, "LINK")

    assert error.value.code == "CHANNEL_UNAVAILABLE"
    assert world.statuses(debts) == [DebtStatus.OPEN]


def test_link_apagado_por_el_dueno_no_esta_disponible(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)
    world.charges._settings = replace(world.charges._settings, payment_link_enabled=lambda: False)

    with pytest.raises(Conflict) as error:
        world.charge(debts, "LINK")

    assert error.value.code == "CHANNEL_UNAVAILABLE"
    assert world.statuses(debts) == [DebtStatus.OPEN]
    assert world.charge(debts, "QR").channel.value == "QR", "los otros canales siguen"


def test_el_barrido_del_proceso_suelta_todo_lo_vencido_en_lotes(world: World) -> None:
    _, debts = world.customer_with_debts(*([1_000] * 30))
    charges = [world.charge([debt]) for debt in debts]
    assert world.charges.sweep_all_expired() == 0

    world.now = max(charge.valid_until for charge in charges) + PAYMENT_GRACE_SECONDS + 1
    assert world.charges.sweep_all_expired(max_batches=1) == 25, "un lote por vuelta"
    assert world.charges.sweep_all_expired() == 5
    assert world.charges.sweep_all_expired() == 0


# --- Deudas y roles ----------------------------------------------------------------


def test_solo_el_dueno_cancela_y_solo_deudas_abiertas(world: World) -> None:
    customer, debts = world.customer_with_debts(1_000, 2_000)

    with pytest.raises(Forbidden):
        world.customers.cancel_debt(EMPLOYEE, debts[0].id)

    assert world.customers.cancel_debt(OWNER, debts[0].id).status is DebtStatus.CANCELLED
    assert world.balance(customer) == 2_000

    world.charge(debts[1:])
    with pytest.raises(Conflict):
        world.customers.cancel_debt(OWNER, debts[1].id)
    with pytest.raises(Conflict):
        world.customers.cancel_debt(OWNER, debts[0].id)
    with pytest.raises(NotFound):
        world.customers.cancel_debt(OWNER, "no-existe")
    assert world.balance(customer) == 2_000


def test_fiado_a_un_cliente_que_no_existe(world: World) -> None:
    with pytest.raises(NotFound) as error:
        world.customers.record_debt(
            EMPLOYEE, customer_id="no-existe", concept="Pan", amount_cents=100
        )
    assert error.value.code == "CUSTOMER_NOT_FOUND"


def test_el_empleado_ve_lo_que_se_debe_y_lo_recien_pagado_el_dueno_todo(world: World) -> None:
    customer, debts = world.customer_with_debts(1_000, 2_000, 3_000)
    world.customers.cancel_debt(OWNER, debts[0].id)
    charge = world.charge(debts[1:2])
    world.deliver(world.pey.pay(charge.pey_reference))

    seen = {d.id for d in world.customers.debts_of(EMPLOYEE, customer.id).debts}
    assert seen == {debts[1].id, debts[2].id}, "abierta y recién pagada; la cancelada no"
    assert len(world.customers.debts_of(OWNER, customer.id).debts) == 3

    world.now += 24 * 60 * 60 + 1
    seen = {d.id for d in world.customers.debts_of(EMPLOYEE, customer.id).debts}
    assert seen == {debts[2].id}, "lo pagado ayer ya es historial del dueño"


def test_la_lista_pone_primero_a_quien_debe(world: World) -> None:
    for name in ("Zoila Ficticia", "Ana Ficticia", "Beto Ficticio"):
        world.customers.register(name=name, phone="5555550102", consent=True)
    beto = world.ledger.list_customers()[2]
    world.customers.record_debt(EMPLOYEE, customer_id=beto.id, concept="Pan", amount_cents=100)

    assert [c.name for c in world.customers.list()] == [
        "Beto Ficticio",
        "Ana Ficticia",
        "Zoila Ficticia",
    ]


# --- Corte del día -----------------------------------------------------------------


def _summaries(world: World) -> Summaries:
    return Summaries(ledger=world.ledger, clock=lambda: world.now)


def test_corte_del_dia_separa_lo_cobrado_lo_anotado_y_lo_que_espera_en_excepciones(
    world: World,
) -> None:
    customer, debts = world.customer_with_debts(4_550, 10_500, 700)
    world.customers.cancel_debt(OWNER, debts[2].id)
    charge = world.charge(debts[:1])
    world.deliver(world.pey.pay(charge.pey_reference))
    world.deliver(world.pey.pay(charge.pey_reference))  # pago adicional: baja la otra nota
    stray = world.pey.pay(charge.pey_reference)
    world.deliver(stray | {"amount": "1.00"})  # monto distinto: va a excepciones

    day = _summaries(world).day(OWNER)

    assert day.is_today
    assert (day.collected_cents, day.collected_count) == (9_100, 2)
    assert day.collected_cents == sum(r.amount_cents for r in world.ledger.receipts.values())
    assert day.collected_by_origin == {"COUNTER": 9_100, "CUSTOMER": 0, "PAYDAY": 0}
    assert day.partial_count == 2, "ninguno de los dos cubrió todo lo disponible"
    assert (day.exception_cents, day.exception_count) == (100, 1)
    assert (day.noted_cents, day.noted_count) == (15_050, 2), "lo cancelado no cuenta"
    assert (day.outstanding_cents, day.owing_customers) == (5_950, 1)
    assert {(p.settled, p.customer_name, p.exception_reason) for p in day.payments} == {
        (True, "Lupita", None),
        (False, None, "AMOUNT_MISMATCH"),
    }
    assert all(p.folio and p.receipt_id for p in day.payments if p.settled)


def test_el_historial_muestra_otro_dia_y_el_corte_respeta_la_hora_local(world: World) -> None:
    _, debts = world.customer_with_debts(5_000)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    summaries = _summaries(world)
    paid_on = summaries.day(OWNER).date

    world.now += 24 * 60 * 60
    today = summaries.day(OWNER)
    yesterday = summaries.day(OWNER, paid_on)

    assert (today.collected_cents, today.payments) == (0, [])
    assert (yesterday.collected_cents, yesterday.is_today) == (5_000, False)
    # 1_800_000_000 es 2027-01-15 08:00 UTC: en el centro de México son las 02:00.
    assert paid_on == "2027-01-15"
    assert (
        Summaries(ledger=world.ledger, clock=lambda: FAKE_NOW - 3 * 3600).day(OWNER).date
        == "2027-01-14"
    ), "a las 05:00 UTC todavía es el día anterior en México"


def test_el_corte_es_solo_del_dueno_y_valida_la_fecha(world: World) -> None:
    summaries = _summaries(world)

    with pytest.raises(Forbidden):
        summaries.day(EMPLOYEE)
    for bad in ("ayer", "2027-13-01", "2099-01-01"):
        with pytest.raises(ValidationError) as error:
            summaries.day(OWNER, bad)
        assert error.value.code == "INVALID_DATE"


# --- Bandeja de excepciones y barrido de vigencias ---------------------------------


def _tray(world: World) -> Exceptions:
    return Exceptions(ledger=world.ledger, clock=lambda: world.now)


def test_la_bandeja_muestra_lo_pendiente_y_resolver_lo_cierra_con_nota(world: World) -> None:
    customer, debts = world.customer_with_debts(4_550)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    world.deliver(world.pey.pay(charge.pey_reference))  # segundo pago: ya no debe nada

    tray = _tray(world).tray(OWNER)
    [case] = tray.open
    assert (case.record.reason, case.record.amount_cents, case.customer_name) == (
        "OVERPAYMENT",
        4_550,
        "Lupita Ficticia",
    )
    assert tray.resolved == [] and _summaries(world).day(OWNER).open_exceptions == 1

    world.now += 60
    resolved = _tray(world).resolve(OWNER, case.record.id, note="  Devolví el pago   en efectivo ")

    assert (resolved.record.status.value, resolved.record.resolution_note) == (
        "RESOLVED",
        "Devolví el pago en efectivo",
    )
    assert (resolved.record.resolved_by, resolved.record.resolved_at) == ("dev-owner", world.now)
    after = _tray(world).tray(OWNER)
    assert after.open == [] and [v.record.id for v in after.resolved] == [case.record.id]
    assert _summaries(world).day(OWNER).open_exceptions == 0
    assert world.balance(customer) == 0, "resolver no mueve dinero ni deudas"


def test_resolver_exige_nota_dueno_y_un_caso_abierto(world: World) -> None:
    _, debts = world.customer_with_debts(4_550)
    charge = world.charge(debts)
    world.deliver(world.pey.pay(charge.pey_reference))
    world.deliver(world.pey.pay(charge.pey_reference))
    [case] = _tray(world).tray(OWNER).open
    tray = _tray(world)

    with pytest.raises(Forbidden):
        tray.tray(EMPLOYEE)
    with pytest.raises(Forbidden):
        tray.resolve(EMPLOYEE, case.record.id, note="Lo revisé")
    for note in ("", "  a ", None, 12):
        with pytest.raises(ValidationError) as error:
            tray.resolve(OWNER, case.record.id, note=note)
        assert error.value.code == "NOTE_REQUIRED"
    with pytest.raises(ValidationError) as error:
        tray.resolve(OWNER, case.record.id, note="x" * 281)
    assert error.value.code == "NOTE_TOO_LONG"
    with pytest.raises(NotFound):
        tray.resolve(OWNER, "no-existe", note="Lo revisé")

    tray.resolve(OWNER, case.record.id, note="Lo revisé")
    with pytest.raises(Conflict) as conflict:
        tray.resolve(OWNER, case.record.id, note="Otra vez")
    assert conflict.value.code == "EXCEPTION_NOT_OPEN"


def test_el_barrido_vence_solo_los_cobros_fuera_de_vigencia_y_suelta_sus_deudas(
    world: World,
) -> None:
    _, debts = world.customer_with_debts(1_000, 2_000, 3_000)
    old = world.charge(debts[:1])
    paid = world.charge(debts[1:2])
    world.deliver(world.pey.pay(paid.pey_reference))
    world.now = old.valid_until + 121

    assert world.charges.sweep_expired() == 1
    fresh = world.charge(debts[2:])

    assert world.ledger.charges[old.id].status is ChargeStatus.EXPIRED
    assert world.ledger.charges[paid.id].status is ChargeStatus.PAID
    assert world.ledger.charges[fresh.id].status is ChargeStatus.PENDING
    assert world.statuses(debts) == [DebtStatus.OPEN, DebtStatus.PAID, DebtStatus.OPEN]
    assert world.reserved(debts) == [0, 0, 3_000]
    assert world.charges.sweep_expired() == 0, "repetirlo no cambia nada"
