"""Reglas de clientes, deudas y cobros. Todos los datos son ficticios."""

import pytest

from fiado.domain.charges import MAX_DEBTS_PER_CHARGE, ChargeStatus, new_charge, pey_concept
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


def _charge(debts, customer=None):
    return new_charge(
        charge_id="cobro-1", customer=customer or _customer(), debts=debts, channel=Channel.QR,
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


def test_la_deuda_solo_avanza_por_las_transiciones_permitidas() -> None:
    debt = _debt()
    charging = debt.start_charging("cobro-1")
    paid = charging.pay(NOW + 10)

    assert (charging.status, charging.charge_id) == (DebtStatus.CHARGING, "cobro-1")
    assert (paid.status, paid.closed_at) == (DebtStatus.PAID, NOW + 10)
    assert charging.release() == debt, "si el cobro vence, vuelve a quedar abierta"
    assert debt.cancel(NOW).status is DebtStatus.CANCELLED

    for forbidden in (
        lambda: charging.start_charging("cobro-2"),  # dos cobros por la misma deuda
        lambda: debt.pay(NOW),  # pagar sin cobro
        lambda: charging.cancel(NOW),  # cancelar mientras se cobra
        lambda: paid.cancel(NOW),
        lambda: paid.pay(NOW),  # nada cambia de estado dos veces
        lambda: paid.release(),
    ):
        with pytest.raises(Conflict):
            forbidden()


def test_solo_las_deudas_abiertas_o_en_cobro_cuentan_en_el_saldo() -> None:
    debt = _debt()

    assert debt.counts_in_balance and debt.start_charging("c").counts_in_balance
    assert not debt.cancel(NOW).counts_in_balance
    assert not debt.start_charging("c").pay(NOW).counts_in_balance


# --- Cobros ------------------------------------------------------------------------


def test_un_cobro_cubre_deudas_completas_y_suma_sus_montos() -> None:
    charge = _charge([_debt("deuda-1", 4_550), _debt("deuda-2", 10_500)])

    assert charge.amount_cents == 15_050
    assert charge.debt_ids == ("deuda-1", "deuda-2")
    assert (charge.status, charge.valid_until) == (ChargeStatus.PENDING, NOW + 600)


def test_un_cobro_rechaza_deudas_ajenas_repetidas_cerradas_o_ninguna() -> None:
    cases = {
        "NO_DEBTS": [],
        "DUPLICATE_DEBT": [_debt(), _debt()],
        "DEBT_OF_ANOTHER_CUSTOMER": [_debt(customer_id="cliente-2")],
        "DEBT_NOT_OPEN": [_debt().start_charging("otro-cobro")],
        "TOO_MANY_DEBTS": [_debt(f"deuda-{n}") for n in range(MAX_DEBTS_PER_CHARGE + 1)],
    }
    for code, debts in cases.items():
        with pytest.raises((ValidationError, Conflict)) as error:
            _charge(debts)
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
        debt_id="d", customer_id="c", concept="Despensa de la quincena con todo y refrescos",
        amount_cents=100, created_by="u", now=NOW,
    )  # fmt: skip

    assert len(pey_concept([long])) <= 40
    assert pey_concept([_debt("a"), _debt("b")]) == "Fiado (2 notas)"


# --- Roles -------------------------------------------------------------------------


def test_solo_el_dueno_pasa_la_guarda_de_dueno() -> None:
    Actor("u1", Role.OWNER).require_owner()
    with pytest.raises(Forbidden):
        Actor("u2", Role.EMPLOYEE).require_owner()
