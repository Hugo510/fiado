"""Límite de crédito por cliente: quién lo fija, cuándo frena una nota y qué se ve."""

import pytest

from fiado.application.customers import Customers
from fiado.domain.errors import CreditLimitExceeded, Forbidden, NotFound, ValidationError
from fiado.domain.roles import Actor, Role
from fiado.domain.settings import StoreSettings
from fiado.entrypoints import presenters
from tests.fakes import FAKE_NOW, InMemoryLedger

OWNER = Actor("dev-owner", Role.OWNER)
EMPLOYEE = Actor("dev-employee", Role.EMPLOYEE)


def _customers(ledger: InMemoryLedger, *, enabled: bool = True) -> Customers:
    ids = iter(f"id-{n:03d}" for n in range(1, 100))
    return Customers(
        ledger=ledger,
        clock=lambda: FAKE_NOW,
        new_id=lambda: next(ids),
        credit_limits_enabled=lambda: enabled,
    )


def _lupita(customers: Customers) -> str:
    return customers.register(name="Lupita Ficticia", phone="5555550101", consent=True).id


def _note(customers: Customers, customer_id: str, cents: int, actor: Actor = EMPLOYEE):
    return customers.record_debt(actor, customer_id=customer_id, concept="Pan", amount_cents=cents)


def test_sin_limite_por_omision_se_fia_lo_que_sea() -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)

    _note(customers, lupita, 5_000_000)

    [customer] = customers.list()
    assert customer.credit_limit_cents is None
    assert customer.credit_available_cents is None
    assert customer.near_credit_limit is False


def test_solo_la_duena_fija_cambia_o_quita_el_limite() -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)

    with pytest.raises(Forbidden):
        customers.set_credit_limit(EMPLOYEE, lupita, 50_000)
    assert customers.set_credit_limit(OWNER, lupita, 50_000).credit_limit_cents == 50_000
    assert customers.set_credit_limit(OWNER, lupita, 80_000).credit_limit_cents == 80_000
    assert customers.set_credit_limit(OWNER, lupita, None).credit_limit_cents is None
    with pytest.raises(NotFound):
        customers.set_credit_limit(OWNER, "nadie", 50_000)


@pytest.mark.parametrize("limit", [0, 99, -500, 10_000_001, 150.5, "500", True])
def test_un_limite_invalido_se_rechaza(limit: object) -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)

    with pytest.raises(ValidationError) as error:
        customers.set_credit_limit(OWNER, lupita, limit)
    assert error.value.code == "INVALID_CREDIT_LIMIT"


def test_una_nota_que_pasa_el_limite_falla_con_su_codigo_y_no_cambia_el_saldo() -> None:
    ledger = InMemoryLedger()
    customers = _customers(ledger)
    lupita = _lupita(customers)
    customers.set_credit_limit(OWNER, lupita, 50_000)
    _note(customers, lupita, 42_000)

    # Ni la dueña se lo salta sin subirlo antes.
    for actor in (EMPLOYEE, OWNER):
        with pytest.raises(CreditLimitExceeded) as error:
            _note(customers, lupita, 8_001, actor)
        assert error.value.code == "CREDIT_LIMIT_EXCEEDED"
        assert error.value.available_cents == 8_000
        assert str(error.value) == "Pasa el límite. Le quedan $80.00."

    _note(customers, lupita, 8_000)  # justo al límite sí cabe
    [customer] = customers.list()
    assert customer.balance_cents == 50_000
    assert customer.credit_available_cents == 0
    assert len(ledger.debts) == 2
    assert ledger.violations() == []


def test_un_limite_abajo_de_lo_que_ya_debe_no_deja_fiarle_mas() -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)
    _note(customers, lupita, 30_000)

    limited = customers.set_credit_limit(OWNER, lupita, 20_000)

    assert limited.credit_available_cents == 0
    with pytest.raises(CreditLimitExceeded) as error:
        _note(customers, lupita, 100)
    assert error.value.available_cents == 0


def test_la_pastilla_aparece_arriba_del_80_por_ciento() -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)
    customers.set_credit_limit(OWNER, lupita, 50_000)

    _note(customers, lupita, 40_000)
    assert customers.list()[0].near_credit_limit is False, "80 % exacto todavía no avisa"
    _note(customers, lupita, 100)
    assert customers.list()[0].near_credit_limit is True


def test_con_el_interruptor_apagado_el_limite_no_frena() -> None:
    ledger = InMemoryLedger()
    lupita = _lupita(_customers(ledger))
    _customers(ledger).set_credit_limit(OWNER, lupita, 10_000)

    _note(_customers(ledger, enabled=False), lupita, 90_000)

    assert ledger.customers[lupita].balance_cents == 90_000


def test_el_empleado_ve_cuanto_le_queda_al_cliente() -> None:
    customers = _customers(InMemoryLedger())
    lupita = _lupita(customers)
    customers.set_credit_limit(OWNER, lupita, 50_000)
    _note(customers, lupita, 45_000)

    view = presenters.customer(customers.list()[0], EMPLOYEE)

    assert view["creditLimitCents"] == 50_000
    assert view["creditAvailableCents"] == 5_000
    assert view["nearCreditLimit"] is True
    assert "phone" not in view


def test_el_interruptor_vive_en_ajustes_y_viene_encendido() -> None:
    settings = StoreSettings(store_name="Abarrotes Ficticios", timezone="America/Mexico_City")

    assert settings.credit_limits_enabled is True
    off = settings.changed(
        public_account_enabled=None, min_partial_cents=None, credit_limits_enabled=False
    )
    assert off.credit_limits_enabled is False
    assert presenters.settings(off)["creditLimitsEnabled"] is False
    with pytest.raises(ValidationError):
        settings.changed(
            public_account_enabled=None, min_partial_cents=None, credit_limits_enabled="no"
        )
