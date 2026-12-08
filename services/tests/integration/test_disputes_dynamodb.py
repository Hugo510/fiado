"""Notas en duda contra DynamoDB Local: las condiciones de cada transacción y sus carreras.

El fixture `dynamodb_table` corre el verificador del invariante al terminar cada
caso. El verificador comprueba que lo que el cliente tiene en duda es la suma
de sus notas en duda y que el disponible guardado de cada nota (la condición de
apartar) es cero mientras está en duda.
"""

import pytest

from fiado.application.disputes import Disputes
from fiado.application.ports import DEBT_DISPUTED_EVENT
from fiado.domain.charges import ChargeStatus
from fiado.domain.debts import DebtStatus, DisputeReason, DisputeResolution, ForgiveReason
from fiado.domain.errors import Conflict, DomainError
from fiado.domain.settlement import ExceptionReason
from tests.integration.test_abonos_dynamodb import EMPLOYEE, OWNER, Shop, _together

pytestmark = pytest.mark.integration


class DisputeShop(Shop):
    def __init__(self, client, table: str) -> None:
        super().__init__(client, table)
        self.disputes = Disputes(
            ledger=self.ledger,
            clock=lambda: self.now,
            expire_due_of=lambda customer_id: self.charges.expire_due_of(customer_id),
        )

    def _id(self) -> str:
        # Como los identificadores reales: solo letras y números.
        return super()._id().replace("-", "")

    def mark(self, customer, debt, reason: str = "NOT_ME"):
        return self.disputes.mark(self.ledger.get_customer(customer.id), debt.id, reason)

    def withdraw(self, customer, debt):
        return self.disputes.withdraw(self.ledger.get_customer(customer.id), debt.id)

    def disputed(self, customer) -> tuple[int, int, int]:
        """Lo que tiene en duda, cuántas notas y lo que se le puede cobrar."""
        current = self.ledger.get_customer(customer.id)
        return current.disputed_cents, current.disputed_count, current.available_cents

    def stored_available(self, debt) -> int:
        return int(self.raw(f"DEBT#{debt.id}")["availableCents"]["N"])

    def exception_reasons(self) -> list[str]:
        return [record.reason for record in self.ledger.list_exceptions()]


@pytest.fixture
def shop(dynamodb_table) -> DisputeShop:
    return DisputeShop(*dynamodb_table)


def test_marcar_quitar_y_resolver_conservan_el_invariante(shop: DisputeShop) -> None:
    customer, (old, new) = shop.customer(9_000, 12_000)

    shop.mark(customer, old, "WRONG_AMOUNT")

    stored = shop.debt(old)
    assert stored.in_dispute and stored.dispute_reason is DisputeReason.WRONG_AMOUNT
    assert shop.state(customer) == (21_000, 0), "el saldo no cambia"
    assert shop.disputed(customer) == (9_000, 1, 12_000)
    assert shop.stored_available(old) == 0, "en duda, la nota guarda cero disponible"
    [event] = shop.ledger.list_events(after="")
    assert (event.type, event.customer_name, event.amount_cents, event.debt_id) == (
        DEBT_DISPUTED_EVENT,
        "Lupita",
        9_000,
        old.id,
    )
    shop.check()

    shop.withdraw(customer, old)
    assert shop.disputed(customer) == (0, 0, 21_000)
    assert shop.stored_available(old) == 9_000
    assert "disputedAt" not in shop.raw(f"DEBT#{old.id}")
    shop.check()

    shop.mark(customer, old)
    shop.mark(customer, new)
    assert shop.disputed(customer) == (21_000, 2, 0)
    shop.check()

    shop.now += 600
    shop.disputes.resolve(EMPLOYEE, old.id, "KEPT")

    kept = shop.debt(old)
    assert (kept.dispute_resolution, kept.dispute_resolved_by, kept.dispute_resolved_at) == (
        DisputeResolution.KEPT,
        EMPLOYEE.user_id,
        shop.now,
    )
    # Al resolver «sí es suya», el disponible vuelve a monto − pagado − perdonado − apartado.
    assert shop.stored_available(old) == 9_000 - 0 - 0 - 0
    assert shop.disputed(customer) == (12_000, 1, 9_000)
    shop.check()

    shop.disputes.resolve(OWNER, new.id, "CANCELLED")

    cancelled = shop.debt(new)
    assert (cancelled.status, cancelled.dispute_resolution, cancelled.dispute_resolved_by) == (
        DebtStatus.CANCELLED,
        DisputeResolution.CANCELLED,
        OWNER.user_id,
    )
    assert shop.state(customer) == (9_000, 0)
    assert shop.disputed(customer) == (0, 0, 9_000)
    assert shop.raw(f"DEBT#{new.id}")["GSI1SK"]["S"].startswith("DEBTX#")


def test_con_pagos_parciales_la_duda_cubre_lo_que_falta_y_vuelve_exacta(shop: DisputeShop) -> None:
    customer, (debt,) = shop.customer(9_000)
    shop.pay(shop.partial(customer, 4_000), "01TXDUDAFICTICIA00000001")

    shop.mark(customer, debt, "ALREADY_PAID")
    assert shop.disputed(customer) == (5_000, 1, 0)
    assert shop.stored_available(debt) == 0
    shop.check()

    shop.disputes.resolve(OWNER, debt.id, "KEPT")
    assert shop.stored_available(debt) == 9_000 - 4_000
    assert shop.disputed(customer) == (0, 0, 5_000)
    shop.check()

    # Vuelve a entrar en un cobro, y solo por lo que falta.
    charge = shop.partial(customer, 5_000)
    assert charge.debt_ids == (debt.id,)
    assert shop.stored_available(debt) == 0


def test_perdonar_lo_que_falta_y_se_pago_por_fuera_cierran_la_duda(shop: DisputeShop) -> None:
    customer, (first, second) = shop.customer(9_000, 12_000)
    shop.pay(shop.partial(customer, 4_000), "01TXDUDAFICTICIA00000002")
    shop.mark(customer, first)
    shop.mark(customer, second, "ALREADY_PAID")
    assert shop.disputed(customer) == (17_000, 2, 0)

    shop.disputes.resolve(OWNER, first.id, "FORGIVEN")
    shop.check()
    shop.disputes.resolve(EMPLOYEE, second.id, "SETTLED_OUTSIDE")

    forgiven, outside = shop.debt(first), shop.debt(second)
    assert (forgiven.status, forgiven.forgiven_cents, forgiven.forgive_reason) == (
        DebtStatus.FORGIVEN,
        5_000,
        ForgiveReason.FORGIVEN,
    )
    assert (outside.status, outside.forgiven_cents, outside.forgive_reason) == (
        DebtStatus.FORGIVEN,
        12_000,
        ForgiveReason.SETTLED_OUTSIDE,
    )
    assert (outside.forgiven_by, outside.dispute_resolution) == (
        EMPLOYEE.user_id,
        DisputeResolution.SETTLED_OUTSIDE,
    )
    assert shop.state(customer) == (0, 0)
    assert shop.disputed(customer) == (0, 0, 0)
    assert len(shop.ledger.list_customer_receipts(customer.id, limit=10).receipts) == 1


def test_se_pago_por_fuera_sin_duda_no_toca_lo_que_esta_en_duda(shop: DisputeShop) -> None:
    customer, (first, second) = shop.customer(9_000, 12_000)
    shop.mark(customer, first)

    shop.customers.settle_outside(EMPLOYEE, second.id)

    assert shop.debt(second).forgive_reason is ForgiveReason.SETTLED_OUTSIDE
    assert shop.debt(second).dispute_resolution is None
    assert shop.state(customer) == (9_000, 0)
    assert shop.disputed(customer) == (9_000, 1, 0)
    assert shop.ledger.list_customer_receipts(customer.id, limit=10).receipts == []


def test_la_base_rechaza_apartar_una_nota_en_duda_aunque_el_caso_de_uso_lo_intente(
    shop: DisputeShop,
) -> None:
    """El candado está en la condición de la escritura, no en quien arma el cobro."""
    customer, (debt,) = shop.customer(9_000)
    stale_customer = shop.ledger.get_customer(customer.id)
    stale_debt = shop.debt(debt)  # leída antes de la duda
    shop.mark(customer, debt)
    from fiado.domain.charges import new_charge, split_whole_debts
    from fiado.domain.payments import Channel

    charge = new_charge(
        charge_id="cobroviejo",
        customer=stale_customer,
        split=split_whole_debts(stale_customer, [stale_debt]),
        channel=Channel.QR,
        created_by=EMPLOYEE.user_id,
        now=shop.now,
        validity_seconds=300,
    )

    with pytest.raises(Conflict):
        shop.ledger.reserve_charge(charge, idempotency_key=None)

    assert shop.ledger.get_charge("cobroviejo") is None
    assert shop.state(customer) == (9_000, 0)
    assert shop.debt(debt).reserved_cents == 0


def test_marcar_y_cobrar_a_la_vez_nunca_dejan_la_nota_en_duda_y_en_cobro(
    shop: DisputeShop,
) -> None:
    for _ in range(6):
        customer, (debt,) = shop.customer(9_000)

        marked, charged = _together(
            lambda c=customer, d=debt: shop.mark(c, d),
            lambda c=customer: shop.partial(c, 9_000),
        )

        stored = shop.debt(debt)
        assert not (stored.in_dispute and stored.reserved_cents), "en duda y apartada a la vez"
        won = [r for r in (marked, charged) if not isinstance(r, Exception)]
        assert len(won) == 1, (marked, charged)
        assert all(
            isinstance(r, DomainError) for r in (marked, charged) if isinstance(r, Exception)
        )
        shop.check()


def test_dos_marcas_simultaneas_cuentan_una_sola_duda(shop: DisputeShop) -> None:
    customer, (debt,) = shop.customer(9_000)

    results = _together(*[lambda: shop.mark(customer, debt) for _ in range(4)])

    assert sum(1 for r in results if not isinstance(r, Exception)) == 1
    assert shop.disputed(customer) == (9_000, 1, 0)
    assert len(shop.ledger.list_events(after="")) == 1


def test_quitar_y_resolver_a_la_vez_descuentan_la_duda_una_sola_vez(shop: DisputeShop) -> None:
    for resolution in ("KEPT", "CANCELLED", "SETTLED_OUTSIDE"):
        customer, (debt,) = shop.customer(9_000)
        shop.mark(customer, debt)

        results = _together(
            lambda c=customer, d=debt: shop.withdraw(c, d),
            lambda d=debt, r=resolution: shop.disputes.resolve(OWNER, d.id, r),
        )

        assert sum(1 for r in results if not isinstance(r, Exception)) == 1, results
        current = shop.ledger.get_customer(customer.id)
        assert (current.disputed_cents, current.disputed_count) == (0, 0)
        shop.check()


def test_un_pago_tardio_no_entra_a_la_nota_en_duda(shop: DisputeShop) -> None:
    customer, (debt,) = shop.customer(9_000)
    charge = shop.partial(customer, 9_000)
    shop.charges.cancel(charge.id)
    shop.mark(customer, debt)

    shop.pay(charge, "01TXDUDAFICTICIA00000003")

    assert shop.exception_reasons() == [ExceptionReason.OVERPAYMENT.value]
    assert (shop.debt(debt).paid_cents, shop.debt(debt).in_dispute) == (0, True)
    assert shop.state(customer) == (9_000, 0)
    assert shop.ledger.get_charge(charge.id).status is ChargeStatus.CANCELLED


def test_la_lista_de_notas_en_duda_lee_solo_a_los_clientes_con_dudas(shop: DisputeShop) -> None:
    lupita, (first, second) = shop.customer(9_000, 12_000)
    beto, (his,) = shop.customer(5_000)
    shop.customer(7_000)
    shop.mark(lupita, second)
    shop.now += 60
    shop.mark(beto, his, "ALREADY_PAID")

    found = shop.disputes.list()

    assert [(e.customer.id, e.debt.id) for e in found.entries] == [
        (lupita.id, second.id),
        (beto.id, his.id),
    ]
    assert found.total_cents == 17_000
