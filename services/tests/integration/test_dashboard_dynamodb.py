"""«Fiado en la calle» contra DynamoDB Local: la fecha de la nota abierta más vieja.

Cada transacción que anota, salda, cancela o perdona mantiene `oldestOpenDebtAt`
en el cliente. El fixture `dynamodb_table` corre el verificador al terminar cada
caso, y el verificador compara esa fecha con las notas de verdad.
"""

import pytest

from fiado.application.dashboard import Dashboards
from fiado.domain.debts import DebtStatus
from fiado.domain.errors import DomainError
from fiado.domain.ids import time_ordered_id
from tests.integration.test_abonos_dynamodb import EMPLOYEE, OWNER, Shop, _together
from tests.test_payday import ZONE

pytestmark = pytest.mark.integration

DAY = 24 * 60 * 60


class Street(Shop):
    def _id(self) -> str:
        # Como los identificadores reales: empiezan por su momento, que es lo que
        # permite leer las notas de un periodo por rango de llave.
        return time_ordered_id(self.now, super()._id().replace("-", ""))

    def oldest(self, customer) -> int | None:
        return self.ledger.get_customer(customer.id).oldest_open_debt_at

    def note(self, customer, cents: int):
        debt = self.customers.record_debt(
            EMPLOYEE, customer_id=customer.id, concept="Abarrotes", amount_cents=cents
        )
        self.now += 60
        return debt

    def pay_notes(self, debts, transaction_id: str):
        charge = self.charges.create(EMPLOYEE, debt_ids=[d.id for d in debts], channel="QR")
        return self.pay(charge, transaction_id)

    def board(self):
        return Dashboards(ledger=self.ledger, clock=lambda: self.now, zone=ZONE).get(OWNER)


@pytest.fixture
def street(dynamodb_table) -> Street:
    return Street(*dynamodb_table)


def test_anotar_fija_la_fecha_solo_si_el_cliente_no_tenia_otra_mas_vieja(street: Street) -> None:
    customer, (first,) = street.customer(4_000)
    assert street.oldest(customer) == first.created_at

    street.note(customer, 3_000)

    assert street.oldest(customer) == first.created_at
    assert "oldestOpenDebtAt" in street.raw(f"CUST#{customer.id}")


def test_con_el_reloj_atrasado_una_nota_mas_vieja_si_mueve_la_fecha(street: Street) -> None:
    # El reloj simulado de las pruebas puede ir hacia atrás: la fecha no debe mentir.
    customer, (first,) = street.customer(4_000)
    street.now -= 10 * DAY

    older = street.note(customer, 1_000)

    assert older.created_at < first.created_at
    assert street.oldest(customer) == older.created_at


def test_saldar_cancelar_y_perdonar_la_mas_vieja_pasan_a_la_siguiente(street: Street) -> None:
    customer, (first, second, third, fourth) = street.customer(4_000, 3_000, 2_000, 5_000)

    street.pay_notes([second], "TX-1")
    assert street.oldest(customer) == first.created_at, "no era la más vieja"

    street.pay_notes([first], "TX-2")
    assert street.oldest(customer) == third.created_at
    assert street.ledger.get_customer(customer.id).last_paid_at == street.now

    street.customers.cancel_debt(OWNER, third.id)
    assert street.oldest(customer) == fourth.created_at

    street.pay(street.partial(customer, 1_000), "TX-3")
    assert street.oldest(customer) == fourth.created_at, "un abono no cierra la nota"
    street.customers.forgive_debt(OWNER, fourth.id)

    assert street.oldest(customer) is None
    assert "oldestOpenDebtAt" not in street.raw(f"CUST#{customer.id}"), "sin notas, sin fecha"


def test_un_pago_tardio_que_cierra_la_mas_vieja_tambien_mueve_la_fecha(street: Street) -> None:
    customer, (first, second) = street.customer(4_000, 3_000)
    charge = street.charges.create(EMPLOYEE, debt_ids=[first.id], channel="QR")
    street.now += 3 * DAY
    street.charges.sweep_expired()

    street.pay(charge, "TX-TARDE")

    assert street.debt(first).status is DebtStatus.PAID
    assert street.oldest(customer) == second.created_at


def test_anotar_mientras_se_cierra_la_ultima_nota_nunca_deja_al_cliente_sin_fecha(
    street: Street,
) -> None:
    for _ in range(6):
        customer, (only,) = street.customer(2_000)

        results = _together(
            lambda only=only: street.customers.cancel_debt(OWNER, only.id),
            lambda customer=customer: street.customers.record_debt(
                EMPLOYEE, customer_id=customer.id, concept="Pan", amount_cents=1_500
            ),
        )

        # Cualquiera puede perder la carrera y pedir reintento; lo guardado siempre cuadra.
        assert all(not isinstance(r, Exception) or isinstance(r, DomainError) for r in results)
        street.check()
        opened = street.ledger.list_open_debts(customer.id)
        expected = min((d.created_at for d in opened), default=None)
        assert street.oldest(customer) == expected


def test_dos_cierres_a_la_vez_dejan_la_fecha_de_la_nota_que_queda(street: Street) -> None:
    for _ in range(6):
        customer, (first, second, third) = street.customer(2_000, 3_000, 4_000)

        _together(
            lambda first=first: street.customers.cancel_debt(OWNER, first.id),
            lambda second=second: street.customers.settle_outside(EMPLOYEE, second.id),
        )

        street.check()
        opened = street.ledger.list_open_debts(customer.id)
        assert street.oldest(customer) == min(d.created_at for d in opened)
        assert third.id in [d.id for d in opened]


def test_lo_cerrado_por_fuera_se_lee_por_rango_de_fecha(street: Street) -> None:
    customer, (first, second, third) = street.customer(2_000, 3_000, 4_000)
    start = street.now
    street.customers.settle_outside(EMPLOYEE, first.id)
    street.now += 2 * DAY
    street.pay(street.partial(customer, 1_000), "TX-ABONO")
    street.customers.settle_outside(OWNER, second.id)

    closures = street.ledger.list_outside_closures_between(start, street.now + 1)
    later = street.ledger.list_outside_closures_between(start + DAY, street.now + 1)

    assert [(c.debt_id, c.cents, c.by, c.by_label) for c in closures] == [
        (first.id, 2_000, "dev-employee", "Empleado"),
        (second.id, 2_000, "dev-owner", "Dueña"),
    ], "de la segunda solo lo que faltaba tras su abono"
    assert [c.debt_id for c in later] == [second.id]
    assert street.ledger.list_outside_closures_between(start - DAY, start) == []


def test_el_tablero_sale_de_la_tabla_con_etiquetas_y_cierres(street: Street) -> None:
    customer, (first, second, third) = street.customer(6_000, 3_000, 1_000)
    street.pay_notes([first], "TX-1")
    street.customers.settle_outside(EMPLOYEE, second.id)

    board = street.board()

    assert (board.total_cents, board.owing_customers) == (1_000, 1)
    [debtor] = board.top_debtors
    assert debtor.customer.oldest_open_debt_at == third.created_at
    assert debtor.customer.last_paid_at is not None
    week, month = board.closures
    assert (week.codi_cents, week.outside_cents) == (6_000, 3_000)
    assert (month.codi_percent, month.outside_percent) == (67, 33)
    [person] = board.people
    assert (person.label, person.noted_count, person.charged_count, person.charged_cents) == (
        "Empleado", 3, 1, 6_000,
    )  # fmt: skip
