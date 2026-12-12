"""Apartar, saldar y soltar contra DynamoDB Local, con escrituras simultáneas.

El fixture `dynamodb_table` comprueba el invariante de saldos al terminar cada
caso; aquí además se comprueba a mitad de los recorridos.
"""

import threading
from itertools import count

import pytest

from fiado.application.charges import Charges, ChargeSettings
from fiado.application.customers import Customers
from fiado.application.exceptions import Exceptions
from fiado.application.ports import PaymentSource, PushCharge, QrCharge, SettlementConflict
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.charges import Allocation, ChargeStatus
from fiado.domain.debts import DebtStatus
from fiado.domain.errors import Conflict, DomainError
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.receipts import AppliedAs
from fiado.domain.roles import Actor, Role
from fiado.infrastructure.dynamodb_ledger import DynamoDbLedger
from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox
from fiado_local.invariant import violations
from tests.fakes import FAKE_NOW, Numbers

pytestmark = pytest.mark.integration
STORE = "tienda-demo"
OWNER = Actor("dev-owner", Role.OWNER)
EMPLOYEE = Actor("dev-employee", Role.EMPLOYEE)


class StubPey:
    """pey mínimo y seguro entre hilos: solo entrega referencias ficticias."""

    def __init__(self) -> None:
        self._numbers = count(1)
        self._lock = threading.Lock()

    def _next(self, prefix: str) -> str:
        with self._lock:
            return f"{prefix}FICTICIO{next(self._numbers):06d}"

    def create_qr(self, **_: object) -> QrCharge:
        return QrCharge(id=self._next("QR"), qr_string="codigo-ficticio", qr_image=None)

    def create_push(self, **_: object) -> PushCharge:
        return PushCharge(transaction_id=self._next("TX"), codi_id="0" * 20)


class Shop:
    """Los casos de uso reales sobre la tabla de la prueba, con reloj movible."""

    def __init__(self, client, table: str) -> None:
        self.client, self.table = client, table
        self.now = FAKE_NOW
        self._ids = count(1)
        self._lock = threading.Lock()
        self.ledger = DynamoDbLedger(client=client, table_name=table, store_id=STORE)
        self.numbers = Numbers()
        self.recorder = RecordPeyPayments(
            inbox=DynamoDbPaymentInbox(client=client, table_name=table),
            ledger=self.ledger,
            store_id=STORE,
            clock=lambda: self.now,
            new_receipt_id=self.numbers.receipt_id,
            new_folio=self.numbers.folio,
        )
        self.customers = Customers(ledger=self.ledger, clock=lambda: self.now, new_id=self._id)
        pey = StubPey()
        self.charges = Charges(
            ledger=self.ledger,
            pey=lambda: pey,
            verifier=lambda: None,
            settings=ChargeSettings(store_id=STORE, bank_account_id=lambda: None),
            clock=lambda: self.now,
            new_id=self._id,
        )

    def _id(self) -> str:
        with self._lock:
            return f"id-{next(self._ids):04d}"

    def customer(self, *amounts: int):
        customer = self.customers.register(name="Lupita Ficticia", phone="5555550101", consent=True)
        debts = []
        for number, amount in enumerate(amounts, start=1):
            debts.append(
                self.customers.record_debt(
                    EMPLOYEE, customer_id=customer.id, concept=f"Nota {number}", amount_cents=amount
                )
            )
            self.now += 60
        return customer, debts

    def partial(self, customer, amount: int, key: str | None = None):
        return self.charges.create(
            EMPLOYEE, customer_id=customer.id, amount_cents=amount, channel="QR",
            idempotency_key=key,
        )  # fmt: skip

    def pay(self, charge, transaction_id: str, amount: int | None = None):
        payment = PaymentNotification(
            transaction_id=transaction_id,
            channel=Channel.QR,
            amount_cents=charge.amount_cents if amount is None else amount,
            pey_reference=charge.pey_reference,
            date_paid=self.now,
            store_id=STORE,
            charge_id=charge.id,
        )
        return self.recorder.execute([payment], source=PaymentSource.WEBHOOK)

    def state(self, customer) -> tuple[int, int]:
        current = self.ledger.get_customer(customer.id)
        return current.balance_cents, current.reserved_cents

    def debt(self, debt):
        return self.ledger.get_debt(debt.id)

    def check(self) -> None:
        assert violations(self.client, self.table, STORE) == []

    def raw(self, sort_key: str) -> dict:
        key = {"PK": {"S": f"STORE#{STORE}"}, "SK": {"S": sort_key}}
        return self.client.get_item(TableName=self.table, Key=key, ConsistentRead=True)["Item"]


@pytest.fixture
def shop(dynamodb_table) -> Shop:
    return Shop(*dynamodb_table)


def _together(*actions):
    """Corre las acciones al mismo tiempo y devuelve el resultado o el error de cada una."""
    barrier = threading.Barrier(len(actions))
    results: list[object] = [None] * len(actions)

    def run(position: int, action) -> None:
        barrier.wait()
        try:
            results[position] = action()
        except Exception as error:  # noqa: BLE001 - la prueba inspecciona el error
            results[position] = error

    threads = [threading.Thread(target=run, args=(n, a)) for n, a in enumerate(actions)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return results


# --- Apartar, saldar y soltar ------------------------------------------------------


def test_apartar_saldar_un_abono_de_100_sobre_notas_de_80_y_120(shop: Shop) -> None:
    customer, (old, new) = shop.customer(8_000, 12_000)

    charge = shop.partial(customer, 10_000)

    assert charge.allocations == (Allocation(old.id, 8_000), Allocation(new.id, 2_000))
    assert shop.state(customer) == (20_000, 10_000)
    assert (shop.debt(old).reserved_cents, shop.debt(new).reserved_cents) == (8_000, 2_000)
    assert shop.raw(f"CHARGE#{charge.id}")["GSI1PK"] == {"S": "PENDING"}
    shop.check()

    result = shop.pay(charge, "01TXABONOFICTICIO00000001")

    assert result.recorded == ("01TXABONOFICTICIO00000001",)
    assert (shop.debt(old).status, shop.debt(old).paid_cents) == (DebtStatus.PAID, 8_000)
    assert (shop.debt(new).status, shop.debt(new).remaining_cents) == (DebtStatus.OPEN, 10_000)
    assert shop.debt(new).reserved_cents == 0
    assert shop.state(customer) == (10_000, 0)
    stored = shop.ledger.get_charge(charge.id)
    assert (stored.status, stored.allocations) == (ChargeStatus.PAID, charge.allocations)
    assert "GSI1PK" not in shop.raw(f"CHARGE#{charge.id}"), "un cobro pagado sale del índice"
    assert shop.raw(f"DEBT#{old.id}")["GSI1SK"]["S"].startswith("DEBTX#")
    assert [d.id for d in shop.ledger.list_open_debts(customer.id)] == [new.id]


def test_soltar_devuelve_lo_apartado_al_vencer_y_al_cancelar(shop: Shop) -> None:
    customer, (old, new) = shop.customer(8_000, 12_000)
    cancelled = shop.partial(customer, 10_000)
    expiring = shop.partial(customer, 6_000)
    assert shop.state(customer) == (20_000, 16_000)

    shop.charges.cancel(cancelled.id)
    assert shop.state(customer) == (20_000, 6_000)
    assert (shop.debt(old).reserved_cents, shop.debt(new).reserved_cents) == (0, 6_000)
    shop.check()

    shop.now = expiring.valid_until + 121
    assert shop.charges.sweep_expired() == 1

    assert shop.state(customer) == (20_000, 0)
    assert shop.ledger.get_charge(expiring.id).status is ChargeStatus.EXPIRED
    assert shop.ledger.get_charge(cancelled.id).status is ChargeStatus.CANCELLED
    for charge in (cancelled, expiring):
        assert "GSI1PK" not in shop.raw(f"CHARGE#{charge.id}")
        with pytest.raises(Conflict):
            shop.ledger.close_charge(charge, ChargeStatus.EXPIRED)
    assert shop.state(customer) == (20_000, 0), "soltar dos veces no devuelve dos veces"


def test_pago_tardio_de_un_cobro_ya_suelto_se_aplica_a_lo_mas_viejo(shop: Shop) -> None:
    customer, (old, new) = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 10_000)
    shop.charges.cancel(charge.id)

    shop.pay(charge, "01TXTARDIAFICTICIA0000001")

    assert shop.state(customer) == (10_000, 0)
    assert (shop.debt(old).status, shop.debt(new).paid_cents) == (DebtStatus.PAID, 2_000)
    assert shop.ledger.list_exceptions() == []
    assert shop.ledger.get_charge(charge.id).status is ChargeStatus.CANCELLED
    [receipt] = shop.ledger.list_customer_receipts(customer.id, limit=20).receipts
    assert (receipt.applied_as, receipt.late) == (AppliedAs.LATE, True)
    assert (receipt.amount_cents, receipt.balance_after_cents) == (10_000, 10_000)
    assert [(line.debt_id, line.cents) for line in receipt.lines] == [
        (old.id, 8_000),
        (new.id, 2_000),
    ]
    [event] = shop.ledger.list_events(after="")
    assert (event.type, event.receipt_id) == ("LATE_PAYMENT_APPLIED", receipt.id)


def test_pago_adicional_de_un_cobro_ya_pagado_baja_la_siguiente_nota(shop: Shop) -> None:
    customer, (old, new) = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 8_000)
    shop.pay(charge, "01TXPRIMERAFICTICIA000001")

    shop.pay(charge, "01TXSEGUNDAFICTICIA000001")  # el mismo código, pagado otra vez

    assert shop.state(customer) == (4_000, 0) and shop.debt(new).paid_cents == 8_000
    receipts = shop.ledger.list_customer_receipts(customer.id, limit=20).receipts
    assert sorted(r.applied_as for r in receipts) == [AppliedAs.ADDITIONAL, AppliedAs.CHARGE]
    assert shop.ledger.get_charge(charge.id).transaction_id == "01TXPRIMERAFICTICIA000001"


def test_pago_tardio_mayor_a_lo_disponible_es_overpayment_y_no_toca_notas(shop: Shop) -> None:
    customer, (old, _) = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 15_000)
    shop.charges.cancel(charge.id)
    shop.partial(customer, 10_000)  # otro cobro vigente aparta $100.00

    shop.pay(charge, "01TXTARDIAFICTICIA0000002")

    assert shop.state(customer) == (20_000, 10_000) and shop.debt(old).paid_cents == 0
    [case] = shop.ledger.list_exceptions()
    assert (case.reason, case.amount_cents) == ("OVERPAYMENT", 15_000)
    assert shop.ledger.list_customer_receipts(customer.id, limit=20).receipts == []


def test_cobro_vencido_que_nadie_ha_soltado_se_salda_fuera_de_tiempo(shop: Shop) -> None:
    customer, (old, _) = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 5_000)
    shop.now = charge.valid_until + 600

    shop.pay(charge, "01TXFUERAFICTICIA00000001")

    assert shop.state(customer) == (15_000, 0) and shop.debt(old).paid_cents == 5_000
    paid = shop.ledger.get_charge(charge.id)
    receipt = shop.ledger.get_receipt(paid.receipt_id)
    assert paid.status is ChargeStatus.PAID
    assert (receipt.applied_as, receipt.late) == (AppliedAs.CHARGE, True)


def test_cobro_vencido_con_monto_distinto_es_amount_mismatch(shop: Shop) -> None:
    customer, _ = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 5_000)
    shop.charges.cancel(charge.id)

    shop.pay(charge, "01TXDISTINTAFICTICIA00001", amount=4_000)

    [case] = shop.ledger.list_exceptions()
    assert case.reason == "AMOUNT_MISMATCH" and shop.state(customer) == (20_000, 0)


def test_el_caso_dice_de_cuanto_era_el_cobro_y_la_cuenta_sabe_que_ya_llego_un_pago(
    shop: Shop,
) -> None:
    customer, _ = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 5_000)
    other = shop.partial(customer, 3_000)
    exceptions = Exceptions(ledger=shop.ledger, clock=lambda: shop.now)
    assert exceptions.held_charge_ids([charge.id, other.id]) == frozenset()

    shop.pay(charge, "01TXDISTINTAFICTICIA00002", amount=5_100)

    [view] = exceptions.tray(OWNER).open
    assert (view.record.amount_cents, view.expected_cents) == (5_100, 5_000)
    assert (view.customer_id, view.customer_name) == (customer.id, customer.name)
    # El cobro sigue pendiente, pero ya no está «esperando»: llegó un pago por revisar.
    assert shop.ledger.get_charge(charge.id).status is ChargeStatus.PENDING
    assert exceptions.held_charge_ids([charge.id, other.id]) == {charge.id}
    assert exceptions.held_charge_ids([]) == frozenset()

    exceptions.resolve(OWNER, view.record.id, note="Le devolví un peso en efectivo")
    assert exceptions.held_charge_ids([charge.id, other.id]) == frozenset()


def test_el_comprobante_se_encuentra_por_folio_por_cliente_y_por_dia(shop: Shop) -> None:
    customer, _ = shop.customer(8_000, 12_000)
    other, _ = shop.customer(3_000)
    for number in range(3):
        shop.pay(shop.partial(customer, 1_000 + number), f"01TXCOMPROBANTEFICTICIA{number}")
        shop.now += 60
    shop.pay(shop.partial(other, 3_000), "01TXCOMPROBANTEFICTICIA9")

    page = shop.ledger.list_customer_receipts(customer.id, limit=2)
    rest = shop.ledger.list_customer_receipts(customer.id, limit=2, cursor=page.next_cursor)

    assert [r.amount_cents for r in page.receipts] == [1_002, 1_001], (
        "del más reciente al más viejo"
    )
    assert [r.amount_cents for r in rest.receipts] == [1_000] and rest.next_cursor is None
    newest = page.receipts[0]
    assert shop.ledger.find_receipt_by_folio(newest.folio) == newest
    assert shop.ledger.get_receipt(newest.id) == newest
    assert shop.ledger.find_receipt_by_folio("F-2222-2222") is None
    assert newest.folio.startswith("F-") and len(newest.folio) == 11
    today = shop.ledger.list_receipts_issued_between(newest.issued_at, newest.issued_at + 1)
    assert today == [newest], "el rango de llave trae solo ese segundo"
    everything = shop.ledger.list_receipts_issued_between(0, shop.now + 1)
    assert sum(r.amount_cents for r in everything) == 6_003


def test_un_folio_repetido_no_se_escribe_y_el_pago_se_reintenta_con_otro(shop: Shop) -> None:
    customer, _ = shop.customer(8_000, 12_000)
    shop.pay(shop.partial(customer, 1_000), "01TXFOLIOFICTICIA00000001")
    [first] = shop.ledger.list_customer_receipts(customer.id, limit=20).receipts
    fresh = shop.numbers.folio
    folios = iter([first.folio, first.folio])
    shop.recorder._new_folio = lambda: next(folios, None) or fresh()

    shop.pay(shop.partial(customer, 2_000), "01TXFOLIOFICTICIA00000002")

    receipts = shop.ledger.list_customer_receipts(customer.id, limit=20).receipts
    assert len({r.folio for r in receipts}) == 2 and shop.state(customer) == (17_000, 0)


def test_un_fiado_que_entra_mientras_se_salda_no_deja_un_saldo_viejo_en_el_comprobante(
    shop: Shop,
) -> None:
    customer, _ = shop.customer(8_000)
    charge = shop.partial(customer, 5_000)
    original = shop.ledger.get_customer
    calls = count(1)

    def get_customer_then_note(customer_id: str):
        found = original(customer_id)
        if next(calls) == 1:  # entre la lectura y la escritura alguien anota otro fiado
            shop.customers.record_debt(
                EMPLOYEE, customer_id=customer_id, concept="Pan", amount_cents=700
            )
        return found

    shop.ledger.get_customer = get_customer_then_note
    shop.pay(charge, "01TXSALDOFICTICIA00000001")
    shop.ledger.get_customer = original

    [receipt] = shop.ledger.list_customer_receipts(customer.id, limit=20).receipts
    assert receipt.balance_after_cents == 3_700 and shop.state(customer) == (3_700, 0)


def test_el_mismo_pago_dos_veces_aplica_una_sola_vez(shop: Shop) -> None:
    customer, _ = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 5_000)

    first = shop.pay(charge, "01TXREPETIDAFICTICIA00001")
    again = shop.pay(charge, "01TXREPETIDAFICTICIA00001")

    assert first.recorded and again.duplicates == ("01TXREPETIDAFICTICIA00001",)
    assert shop.state(customer) == (15_000, 0)


def test_el_barrido_lee_el_indice_de_pendientes_y_no_los_cobros_cerrados(shop: Shop) -> None:
    customer, _ = shop.customer(*([1_000] * 6))
    closed = [shop.partial(customer, 1_000) for _ in range(3)]
    for number, charge in enumerate(closed):
        shop.pay(charge, f"01TXBARRIDOFICTICIA00000{number}")
    due = shop.partial(customer, 1_000)
    shop.now += 300
    fresh = shop.partial(customer, 1_000)
    shop.now = due.valid_until + 121
    queries: list[dict] = []
    query = shop.client.query
    shop.client.query = lambda **arguments: queries.append(arguments) or query(**arguments)
    try:
        expired = shop.charges.sweep_expired()
    finally:
        del shop.client.query

    assert expired == 1
    assert shop.ledger.get_charge(due.id).status is ChargeStatus.EXPIRED
    assert shop.ledger.get_charge(fresh.id).status is ChargeStatus.PENDING
    [only] = queries
    assert only["IndexName"] == "GSI1" and "GSI1SK <= :until" in only["KeyConditionExpression"]
    assert only["ExpressionAttributeValues"][":pending"] == {"S": "PENDING"}
    assert [c.id for c in shop.ledger.list_pending_charges()] == [fresh.id]


def test_el_barrido_suelta_por_lotes_y_deja_el_resto_para_la_siguiente_vuelta(
    shop: Shop, monkeypatch
) -> None:
    monkeypatch.setattr("fiado.application.charges.SWEEP_BATCH", 2)
    customer, _ = shop.customer(*([1_000] * 5))
    charges = [shop.partial(customer, 1_000) for _ in range(5)]
    shop.now = charges[-1].valid_until + 121

    assert [shop.charges.sweep_expired() for _ in range(4)] == [2, 2, 1, 0]
    assert shop.state(customer) == (5_000, 0)


# --- Escrituras simultáneas --------------------------------------------------------


@pytest.mark.parametrize("round_number", range(5))
def test_dos_cobros_simultaneos_nunca_apartan_mas_que_lo_disponible(
    shop: Shop, round_number: int
) -> None:
    customer, _ = shop.customer(8_000, 12_000)

    results = _together(*[lambda: shop.partial(customer, 15_000)] * 2)

    created = [r for r in results if not isinstance(r, Exception)]
    failed = [r for r in results if isinstance(r, Exception)]
    assert len(created) == 1 and len(failed) == 1
    assert isinstance(failed[0], DomainError), failed[0]
    assert shop.state(customer) == (20_000, 15_000)
    assert sum(c.amount_cents for c in shop.ledger.list_pending_charges()) == 15_000


@pytest.mark.parametrize("round_number", range(5))
def test_muchos_abonos_simultaneos_apartan_a_lo_mas_el_saldo(shop: Shop, round_number: int) -> None:
    customer, _ = shop.customer(3_000, 3_000, 3_000)  # disponible: $90

    results = _together(*[lambda: shop.partial(customer, 2_000)] * 6)  # piden $120

    created = [r for r in results if not isinstance(r, Exception)]
    assert all(isinstance(r, DomainError) for r in results if isinstance(r, Exception)), results
    balance, reserved = shop.state(customer)
    assert reserved == sum(c.amount_cents for c in created) <= balance == 9_000
    assert len(created) <= 4
    shop.check()


@pytest.mark.parametrize("round_number", range(5))
def test_el_pago_que_llega_mientras_el_cobro_vence_tiene_un_solo_resultado(
    shop: Shop, round_number: int
) -> None:
    customer, (old, _) = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 5_000)
    shop.now = charge.valid_until + 60  # dentro del margen: el pago todavía es válido

    def expire() -> None:
        shop.ledger.close_charge(charge, ChargeStatus.EXPIRED)

    paid, expired = _together(lambda: shop.pay(charge, "01TXCARRERAFICTICIA000001"), expire)

    assert not isinstance(paid, Exception), paid
    status = shop.ledger.get_charge(charge.id).status
    if status is ChargeStatus.PAID:
        assert isinstance(expired, Conflict), "el vencimiento perdió: no suelta nada"
        assert shop.state(customer) == (15_000, 0) and shop.debt(old).paid_cents == 5_000
        assert shop.ledger.list_exceptions() == []
    else:
        # El vencimiento ganó y soltó lo apartado: el pago entra como tardío.
        assert status is ChargeStatus.EXPIRED and expired is None
        assert shop.state(customer) == (15_000, 0) and shop.debt(old).paid_cents == 5_000
        assert shop.ledger.list_exceptions() == []
    assert shop.debt(old).reserved_cents == 0


@pytest.mark.parametrize("round_number", range(3))
def test_dos_abonos_de_la_misma_nota_pagados_a_la_vez_se_aplican_los_dos(
    shop: Shop, round_number: int
) -> None:
    customer, (debt,) = shop.customer(10_000)
    first, second = shop.partial(customer, 3_000), shop.partial(customer, 4_000)

    results = _together(
        lambda: shop.pay(first, "01TXJUNTASFICTICIA0000001"),
        lambda: shop.pay(second, "01TXJUNTASFICTICIA0000002"),
    )

    assert not any(isinstance(r, Exception) for r in results), results
    assert (shop.debt(debt).paid_cents, shop.debt(debt).reserved_cents) == (7_000, 0)
    assert shop.state(customer) == (3_000, 0)


def test_la_misma_clave_en_dos_intentos_simultaneos_crea_un_solo_cobro(shop: Shop) -> None:
    customer, _ = shop.customer(8_000, 12_000)

    results = _together(*[lambda: shop.partial(customer, 5_000, key="clave-carrera-0001")] * 2)

    assert not any(isinstance(r, Exception) for r in results), results
    assert len({charge.id for charge in results}) == 1
    assert shop.state(customer) == (20_000, 5_000)


# --- Perdonar y cancelar notas -----------------------------------------------------


def test_perdonar_y_cancelar_escriben_nota_y_saldo_juntos(shop: Shop) -> None:
    customer, (partly, untouched) = shop.customer(8_000, 12_000)
    shop.pay(shop.partial(customer, 3_000), "01TXPERDONFICTICIA0000001")
    pending = shop.partial(customer, 1_000)

    with pytest.raises(Conflict):
        shop.ledger.forgive_debt(shop.debt(partly), by="dev-owner", at=shop.now)
    shop.charges.cancel(pending.id)
    stale = shop.debt(untouched)
    shop.customers.forgive_debt(OWNER, partly.id)
    shop.customers.cancel_debt(OWNER, untouched.id)

    forgiven = shop.debt(partly)
    assert (forgiven.status, forgiven.paid_cents, forgiven.forgiven_cents) == (
        DebtStatus.FORGIVEN, 3_000, 5_000,
    )  # fmt: skip
    assert shop.debt(untouched).status is DebtStatus.CANCELLED
    assert shop.state(customer) == (0, 0)
    assert shop.ledger.list_open_debts(customer.id) == []
    assert len(shop.ledger.list_customer_debts(customer.id)) == 2, "siguen en su historial"
    with pytest.raises(Conflict):
        shop.ledger.cancel_debt(stale, at=shop.now)
    assert shop.state(customer) == (0, 0), "cerrar dos veces no baja el saldo dos veces"


def test_una_nota_con_cobro_en_curso_o_con_pagos_no_se_cancela_en_la_tabla(shop: Shop) -> None:
    customer, (reserved, partly) = shop.customer(1_000, 12_000)
    shop.partial(customer, 1_000)  # aparta toda la nota más vieja
    read_before_payment = shop.debt(partly)
    shop.pay(shop.partial(customer, 2_000), "01TXCANCELAFICTICIA000001")

    for stale in (shop.debt(reserved), read_before_payment):
        # El caso de uso lo impide antes; aquí se prueba la condición de la escritura.
        with pytest.raises(Conflict):
            shop.ledger.cancel_debt(stale, at=shop.now)
    assert shop.state(customer) == (11_000, 1_000)


# --- Pago guardado por un choque repetido y «reintentar aplicar» ---------------------


class _ConflictingInbox:
    """El inbox real, pero toda escritura que salda choca mientras `conflicting`."""

    def __init__(self, real: DynamoDbPaymentInbox) -> None:
        self.real, self.conflicting = real, True

    def record(self, *, payments, **rest):
        if self.conflicting and any(stored.settlement for stored in payments):
            raise SettlementConflict()
        return self.real.record(payments=payments, **rest)

    def apply_held(self, stored, **rest):
        return self.real.apply_held(stored, **rest)


def test_pago_que_choca_siempre_se_guarda_y_luego_se_aplica_una_sola_vez(shop: Shop) -> None:
    customer, debts = shop.customer(8_000, 12_000)
    charge = shop.partial(customer, 10_000)
    inbox = _ConflictingInbox(shop.recorder._inbox)
    shop.recorder._inbox = inbox

    result = shop.pay(charge, "tx-ficticia-choque")

    assert result.recorded == ("tx-ficticia-choque",)
    payment = shop.raw("PAY#tx-ficticia-choque")
    assert payment["settled"] == {"BOOL": False}
    assert payment["exceptionReason"] == {"S": "SETTLEMENT_CONFLICT"}
    (case,) = shop.ledger.list_exceptions()
    assert (case.reason, case.amount_cents, case.is_open) == ("SETTLEMENT_CONFLICT", 10_000, True)
    assert shop.ledger.count_open_exceptions() == 1
    assert shop.state(customer) == (20_000, 10_000), "ninguna nota cambió"
    shop.check()

    inbox.conflicting = False
    outcomes = _together(
        lambda: shop.recorder.retry_held(OWNER, case.id),
        lambda: shop.recorder.retry_held(OWNER, case.id),
    )

    assert sum(1 for outcome in outcomes if outcome is None) == 1, "dos toques, una aplicación"
    assert shop.state(customer) == (10_000, 0)
    assert shop.debt(debts[0]).status is DebtStatus.PAID
    assert shop.ledger.get_charge(charge.id).status is ChargeStatus.PAID
    page = shop.ledger.list_customer_receipts(customer.id, limit=5)
    assert [receipt.amount_cents for receipt in page.receipts] == [10_000]
    payment = shop.raw("PAY#tx-ficticia-choque")
    assert payment["settled"] == {"BOOL": True} and "exceptionReason" not in payment
    (closed,) = shop.ledger.list_exceptions()
    assert not closed.is_open and page.receipts[0].folio in closed.resolution_note
    assert shop.ledger.count_open_exceptions() == 0
