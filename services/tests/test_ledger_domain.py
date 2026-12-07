"""Reglas de clientes, deudas y cobros. Todos los datos son ficticios."""

from dataclasses import replace

import pytest

from fiado.domain.charges import (
    MAX_ALLOCATIONS,
    MAX_PUSH_CENTS,
    Allocation,
    ChargeKind,
    ChargeOrigin,
    ChargeStatus,
    new_charge,
    pey_concept,
    require_chargeable_amount,
    split_oldest_first,
    split_whole_debts,
)
from fiado.domain.customers import new_customer, normalize_phone
from fiado.domain.debts import DebtStatus, new_debt
from fiado.domain.errors import Conflict, Forbidden, ValidationError
from fiado.domain.payments import Channel
from fiado.domain.roles import Actor, Role

NOW = 1_800_000_000


def _customer(customer_id: str = "cliente-1"):
    return new_customer(
        customer_id=customer_id, name="  Lupita   Ficticia ", phone="55 5555 0101", consent=True,
        now=NOW,
    )  # fmt: skip


def _debt(debt_id: str = "deuda-1", amount_cents: int = 4_550, customer_id: str = "cliente-1"):
    return new_debt(
        debt_id=debt_id, customer_id=customer_id, concept="Refrescos y pan",
        amount_cents=amount_cents, created_by="dev-employee", now=NOW,
    )  # fmt: skip


def _owing(customer, debts):
    """El cliente con el saldo y lo apartado que le dan sus notas."""
    return replace(
        customer,
        balance_cents=sum(d.remaining_cents for d in debts),
        reserved_cents=sum(d.reserved_cents for d in debts),
    )


def _charge(debts, customer=None, split=None):
    customer = _owing(customer or _customer(), debts)
    return new_charge(
        charge_id="cobro-1", customer=customer,
        split=split or split_whole_debts(customer, debts), channel=Channel.QR,
        created_by="dev-employee", now=NOW, validity_seconds=600,
    )  # fmt: skip


# --- Clientes ----------------------------------------------------------------------


def test_cliente_nuevo_limpia_el_nombre_y_el_celular_y_registra_el_consentimiento() -> None:
    customer = _customer()

    assert (customer.name, customer.phone) == ("Lupita Ficticia", "5555550101")
    assert (customer.consent_at, customer.balance_cents, customer.owes) == (NOW, 0, False)
    assert customer.masked_phone.endswith("0101") and "5555" not in customer.masked_phone[:-4]


@pytest.mark.parametrize("consent", [False, None, "sí", 1])
def test_sin_consentimiento_explicito_no_hay_cliente(consent: object) -> None:
    with pytest.raises(ValidationError) as error:
        new_customer(
            customer_id="c", name="Lupita Ficticia", phone="5555550101", consent=consent, now=NOW
        )
    assert error.value.code == "CONSENT_REQUIRED"


@pytest.mark.parametrize(
    "phone", ["555555010", "55555501011", "55-5555-01O1", "", None, 5555550101]
)
def test_celular_que_no_tiene_diez_digitos_se_rechaza(phone: object) -> None:
    with pytest.raises(ValidationError) as error:
        normalize_phone(phone)
    assert error.value.code == "INVALID_PHONE"


@pytest.mark.parametrize(
    "phone", ["5555550101", "55 5555 0101", "(55) 5555-0101", "+52 55 5555 0101"]
)
def test_celular_acepta_formatos_comunes(phone: str) -> None:
    assert normalize_phone(phone) == "5555550101"


@pytest.mark.parametrize("name", ["", "   ", None, "x" * 61])
def test_nombre_vacio_o_demasiado_largo_se_rechaza(name: object) -> None:
    with pytest.raises(ValidationError) as error:
        new_customer(customer_id="c", name=name, phone="5555550101", consent=True, now=NOW)
    assert error.value.code == "INVALID_NAME"


# --- Deudas ------------------------------------------------------------------------


@pytest.mark.parametrize("amount", [0, -1, 45.5, "4550", True, None, 10_000_001])
def test_el_monto_de_una_deuda_son_centavos_enteros_mayores_a_cero(amount: object) -> None:
    with pytest.raises(ValidationError) as error:
        new_debt(
            debt_id="d", customer_id="c", concept="Pan", amount_cents=amount, created_by="u",
            now=NOW,
        )  # fmt: skip
    assert error.value.code == "INVALID_AMOUNT"


def test_la_nota_aparta_paga_por_partes_y_se_cierra_al_completarse() -> None:
    debt = _debt(amount_cents=12_000)
    reserved = debt.reserve(5_000)
    part = reserved.pay(5_000, NOW + 10)
    done = part.reserve(7_000).pay(7_000, NOW + 20)

    assert (reserved.remaining_cents, reserved.available_cents) == (12_000, 7_000)
    assert (part.status, part.paid_cents, part.remaining_cents) == (DebtStatus.OPEN, 5_000, 7_000)
    assert (part.reserved_cents, part.closed_at) == (0, None)
    assert (done.status, done.closed_at, done.remaining_cents) == (DebtStatus.PAID, NOW + 20, 0)
    assert reserved.release(5_000) == debt, "si el cobro vence, vuelve a quedar disponible"
    assert debt.cancel(NOW).status is DebtStatus.CANCELLED

    for forbidden in (
        lambda: reserved.reserve(7_001),  # un peso no se aparta dos veces
        lambda: debt.reserve(0),
        lambda: debt.pay(100, NOW),  # pagar sin cobro que lo haya apartado
        lambda: reserved.pay(5_001, NOW),
        lambda: reserved.release(5_001),
        lambda: reserved.cancel(NOW),  # cancelar con un cobro en curso
        lambda: part.cancel(NOW),  # cancelar una nota con pagos
        lambda: done.cancel(NOW),
        lambda: done.reserve(1),  # nada cambia después de cerrarse
    ):
        with pytest.raises(Conflict):
            forbidden()


def test_perdonar_el_resto_cierra_una_nota_con_pago_parcial_sin_contarlo_como_cobrado() -> None:
    debt = _debt(amount_cents=12_000)
    part = debt.reserve(5_000).pay(5_000, NOW + 10)
    forgiven = part.forgive(by="dev-owner", at=NOW + 20)

    assert (forgiven.status, forgiven.forgiven_cents) == (DebtStatus.FORGIVEN, 7_000)
    assert (forgiven.paid_cents, forgiven.forgiven_by, forgiven.closed_at) == (
        5_000, "dev-owner", NOW + 20,
    )  # fmt: skip
    assert (forgiven.remaining_cents, forgiven.counts_in_balance) == (0, False)

    cases = {
        "DEBT_NOT_PARTLY_PAID": lambda: debt.forgive(by="dev-owner", at=NOW),
        "DEBT_RESERVED": lambda: part.reserve(1_000).forgive(by="dev-owner", at=NOW),
        "DEBT_NOT_OPEN": lambda: forgiven.forgive(by="dev-owner", at=NOW),
    }
    for code, forbidden in cases.items():
        with pytest.raises(Conflict) as error:
            forbidden()
        assert error.value.code == code


def test_solo_las_notas_abiertas_cuentan_en_el_saldo() -> None:
    debt = _debt()

    assert debt.counts_in_balance and debt.reserve(100).counts_in_balance
    assert not debt.cancel(NOW).counts_in_balance
    assert not debt.reserve(4_550).pay(4_550, NOW).counts_in_balance


# --- Reparto de un abono -----------------------------------------------------------


def _aged(debt_id: str, amount_cents: int, age: int):
    return replace(_debt(debt_id, amount_cents), created_at=NOW - age)


def test_un_abono_de_100_sobre_notas_de_80_y_120_paga_la_vieja_y_deja_100_en_la_otra() -> None:
    old, new = _aged("vieja", 8_000, age=200), _aged("nueva", 12_000, age=100)

    split = split_oldest_first([new, old], 10_000)

    assert split.allocations == (Allocation("vieja", 8_000), Allocation("nueva", 2_000))
    assert (split.total_cents, split.truncated) == (10_000, False)
    after_old = old.reserve(8_000).pay(8_000, NOW)
    after_new = new.reserve(2_000).pay(2_000, NOW)
    assert (after_old.status, after_new.status) == (DebtStatus.PAID, DebtStatus.OPEN)
    assert after_new.remaining_cents == 10_000


def test_el_reparto_salta_lo_ya_apartado_y_nunca_pasa_de_lo_disponible() -> None:
    old = _aged("vieja", 8_000, age=200).reserve(8_000)  # toda en otro cobro
    half = _aged("media", 5_000, age=150).reserve(2_000)
    new = _aged("nueva", 12_000, age=100)

    split = split_oldest_first([old, half, new], 4_000)

    assert split.allocations == (Allocation("media", 3_000), Allocation("nueva", 1_000))
    with pytest.raises(Conflict) as error:
        split_oldest_first([old, half, new], 15_001)
    assert error.value.code == "AMOUNT_NOT_AVAILABLE"


def test_si_hacen_falta_mas_de_20_notas_el_cobro_cubre_las_20_mas_viejas_y_lo_indica() -> None:
    debts = [_aged(f"nota-{n:02d}", 1_000, age=100 - n) for n in range(25)]

    split = split_oldest_first(debts, 25_000)

    assert len(split.allocations) == MAX_ALLOCATIONS and split.truncated
    assert split.total_cents == 20_000
    assert [a.debt_id for a in split.allocations] == [f"nota-{n:02d}" for n in range(20)]
    exact = split_oldest_first(debts, 20_000)
    assert (len(exact.allocations), exact.truncated) == (20, False)


def test_el_monto_de_un_abono_va_del_minimo_a_lo_disponible() -> None:
    customer = replace(_customer(), balance_cents=26_350, reserved_cents=6_350)  # disponible $200

    def check(amount: object, channel: Channel = Channel.QR, minimum: int = 1_000) -> int:
        return require_chargeable_amount(
            amount, customer=customer, channel=channel, min_partial_cents=minimum
        )

    assert check(1_000) == 1_000 and check(20_000) == 20_000
    cases = {
        999: "AMOUNT_BELOW_MINIMUM",
        20_001: "AMOUNT_ABOVE_AVAILABLE",
        0: "INVALID_AMOUNT",
        -5: "INVALID_AMOUNT",
        100.0: "INVALID_AMOUNT",
        "1000": "INVALID_AMOUNT",
        True: "INVALID_AMOUNT",
    }
    for amount, code in cases.items():
        with pytest.raises(ValidationError) as error:
            check(amount)
        assert error.value.code == code


def test_pagar_todo_lo_disponible_no_tiene_minimo_y_sin_disponible_no_hay_cobro() -> None:
    small = replace(_customer(), balance_cents=450)
    held = replace(_customer(), balance_cents=5_000, reserved_cents=5_000)

    assert require_chargeable_amount(450, customer=small, channel=Channel.QR) == 450
    with pytest.raises(Conflict) as error:
        require_chargeable_amount(1_000, customer=held, channel=Channel.QR)
    assert error.value.code == "NOTHING_AVAILABLE"


def test_la_solicitud_al_celular_tiene_el_tope_de_pey() -> None:
    rich = replace(_customer(), balance_cents=MAX_PUSH_CENTS + 5_000)

    assert require_chargeable_amount(MAX_PUSH_CENTS, customer=rich, channel=Channel.PUSH)
    assert require_chargeable_amount(MAX_PUSH_CENTS + 1_000, customer=rich, channel=Channel.QR)
    with pytest.raises(ValidationError) as error:
        require_chargeable_amount(MAX_PUSH_CENTS + 1, customer=rich, channel=Channel.PUSH)
    assert error.value.code == "AMOUNT_ABOVE_CHANNEL_LIMIT"


# --- Cobros ------------------------------------------------------------------------


def test_un_cobro_por_notas_aparta_todo_lo_disponible_de_cada_una() -> None:
    part = _debt("deuda-2", 10_500).reserve(500).pay(500, NOW)
    charge = _charge([_debt("deuda-1", 4_550), part])

    assert charge.amount_cents == 14_550
    assert charge.allocations == (Allocation("deuda-1", 4_550), Allocation("deuda-2", 10_000))
    assert charge.debt_ids == ("deuda-1", "deuda-2")
    assert (charge.status, charge.valid_until) == (ChargeStatus.PENDING, NOW + 600)
    assert (charge.origin, charge.kind) == (ChargeOrigin.COUNTER, ChargeKind.FULL)


def test_un_cobro_es_abono_cuando_no_cubre_todo_lo_disponible_del_cliente() -> None:
    debts = [_aged("vieja", 8_000, age=200), _aged("nueva", 12_000, age=100)]

    partial = _charge(debts, split=split_oldest_first(debts, 10_000))
    whole = _charge(debts, split=split_oldest_first(debts, 20_000))
    one_note = _charge(debts, split=split_whole_debts(_customer(), debts[:1]))

    assert (partial.kind, partial.amount_cents) == (ChargeKind.PARTIAL, 10_000)
    assert whole.kind is ChargeKind.FULL
    assert one_note.kind is ChargeKind.PARTIAL, "una sola nota de dos no es todo lo disponible"


def test_un_cobro_rechaza_notas_ajenas_repetidas_sin_disponible_o_ninguna() -> None:
    cases = {
        "NO_DEBTS": [],
        "DUPLICATE_DEBT": [_debt(), _debt()],
        "DEBT_OF_ANOTHER_CUSTOMER": [_debt(customer_id="cliente-2")],
        "DEBT_NOT_OPEN": [_debt().reserve(4_550)],
        "TOO_MANY_DEBTS": [_debt(f"deuda-{n}") for n in range(MAX_ALLOCATIONS + 1)],
    }
    for code, debts in cases.items():
        with pytest.raises((ValidationError, Conflict)) as error:
            split_whole_debts(_customer(), debts)
        assert error.value.code == code


def test_un_cobro_se_paga_una_sola_vez_y_no_se_cierra_dos_veces() -> None:
    charge = _charge([_debt()])
    paid = charge.paid(transaction_id="01TX", at=NOW + 5)

    assert (paid.status, paid.paid_at, paid.transaction_id) == (ChargeStatus.PAID, NOW + 5, "01TX")
    with pytest.raises(Conflict):
        paid.paid(transaction_id="01TXOTRA", at=NOW + 6)
    with pytest.raises(Conflict):
        paid.closed(ChargeStatus.EXPIRED)
    with pytest.raises(Conflict):
        charge.closed(ChargeStatus.EXPIRED).closed(ChargeStatus.CANCELLED)


def test_el_cobro_vence_pasada_su_vigencia_mas_el_margen() -> None:
    charge = _charge([_debt()])

    assert not charge.should_expire(charge.valid_until + 120)
    assert charge.should_expire(charge.valid_until + 121)
    assert not charge.paid(transaction_id="t", at=NOW).should_expire(charge.valid_until + 999)


def test_el_concepto_para_pey_cabe_en_40_caracteres_y_no_lleva_datos_del_cliente() -> None:
    long = new_debt(
        debt_id="d", customer_id="cliente-1",
        concept="Despensa de la quincena con todo y refrescos",
        amount_cents=100, created_by="u", now=NOW,
    )  # fmt: skip

    two = [_debt("a"), _debt("b")]
    assert len(pey_concept(_charge([long]), [long])) <= 40
    assert pey_concept(_charge(two), two) == "Fiado (2 notas)"
    assert pey_concept(_charge(two, split=split_oldest_first(two, 5_000)), two) == "Abono a fiado"


# --- Roles -------------------------------------------------------------------------


def test_solo_el_dueno_pasa_la_guarda_de_dueno() -> None:
    Actor("u1", Role.OWNER).require_owner()
    with pytest.raises(Forbidden):
        Actor("u2", Role.EMPLOYEE).require_owner()
