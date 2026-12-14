"""«Fiado en la calle»: el tablero del dueño, sin leer las notas del negocio.

En memoria. El verificador, que ya comprueba la fecha de la nota abierta más
vieja y el último pago de cada cliente, corre al terminar cada caso (fixture
`world`). Lo mismo contra DynamoDB Local está en
tests/integration/test_dashboard_dynamodb.py.
"""

from datetime import date, timedelta

import pytest

from fiado.application.dashboard import ClosureShare, Dashboards, age_bucket
from fiado.domain.errors import Forbidden
from fiado.domain.roles import Actor, Role
from fiado.entrypoints import presenters
from tests.test_fiado_flow import EMPLOYEE, OWNER
from tests.test_payday import ZONE, Town

TODAY = date(2026, 12, 11)
MARTA = Actor("usuario-marta", Role.EMPLOYEE, email="marta@fiado.example", name="Marta Ficticia")


@pytest.fixture
def town(world) -> Town:
    town = Town(world)
    town.at(TODAY, 12)
    return town


def _dashboards(town: Town) -> Dashboards:
    return Dashboards(ledger=town.ledger, clock=lambda: town.world.now, zone=ZONE)


def _board(town: Town):
    return _dashboards(town).get(OWNER)


def _customer(town: Town, name: str, phone: str):
    return town.world.customers.register(name=name, phone=phone, consent=True)


def _note(town: Town, customer, cents: int, *, days_ago: int = 0, by: Actor = EMPLOYEE):
    """Una nota anotada hace `days_ago` días; el reloj vuelve a donde estaba."""
    now = town.world.now
    town.at(TODAY - timedelta(days=days_ago), 10)
    debt = town.world.customers.record_debt(
        by, customer_id=customer.id, concept="Abarrotes", amount_cents=cents
    )
    town.world.now = now
    return debt


def _pay_from_phone(town: Town, customer, cents: int) -> None:
    """El cliente paga desde Mi cuenta con su enlace."""
    token = town.links.share(customer.id).token
    town.pay(town.public.pay(token, amount_cents=cents, channel="QR").charge)


def _pay(town: Town, debts, *, by: Actor = EMPLOYEE):
    charge = town.world.charges.create(by, debt_ids=[d.id for d in debts], channel="QR")
    town.pay(charge)
    return charge


# --- Acceso ----------------------------------------------------------------------------


def test_el_empleado_no_puede_abrir_el_tablero(town: Town) -> None:
    with pytest.raises(Forbidden):
        _dashboards(town).get(EMPLOYEE)


def test_el_tablero_no_lee_las_notas_del_negocio(town: Town, monkeypatch) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    for days in (40, 20, 3):
        _note(town, lupita, 1_000, days_ago=days)

    def forbidden(*_: object, **__: object):
        raise AssertionError("el tablero no puede leer las notas de un cliente ni todas las notas")

    for reader in ("list_open_debts", "list_customer_debts", "get_debt"):
        monkeypatch.setattr(town.ledger, reader, forbidden)
    board = _board(town)

    assert board.total_cents == 3_000
    assert [bucket.cents for bucket in board.aging] == [0, 0, 0, 3_000]


# --- Total y antigüedad ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("days", "bucket"),
    [
        (0, "UP_TO_7"),
        (7, "UP_TO_7"),
        (8, "FROM_8_TO_15"),
        (15, "FROM_8_TO_15"),
        (16, "FROM_16_TO_30"),
        (30, "FROM_16_TO_30"),
        (31, "OVER_30"),
        (400, "OVER_30"),
    ],
)
def test_cada_edad_cae_en_su_grupo(days: int, bucket: str) -> None:
    assert age_bucket(days) == bucket


def test_la_antiguedad_es_por_cliente_todo_su_saldo_cae_en_su_nota_mas_vieja(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    chuy = _customer(town, "Chuy Ficticio", "5555550102")
    al_corriente = _customer(town, "Rosa Ficticia", "5555550103")
    _note(town, lupita, 5_000, days_ago=20)
    _note(town, lupita, 7_000, days_ago=1)
    _note(town, chuy, 3_000, days_ago=7)

    board = _board(town)

    assert (board.total_cents, board.owing_customers) == (15_000, 2)
    assert [(b.key, b.cents, b.customers) for b in board.aging] == [
        ("UP_TO_7", 3_000, 1),
        ("FROM_8_TO_15", 0, 0),
        ("FROM_16_TO_30", 12_000, 1),
        ("OVER_30", 0, 0),
    ]
    assert sum(bucket.cents for bucket in board.aging) == board.total_cents
    assert al_corriente.id not in [debtor.customer.id for debtor in board.top_debtors]


def test_una_nota_en_duda_cuenta_para_la_antiguedad(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    old = _note(town, lupita, 5_000, days_ago=40)
    _note(town, lupita, 2_000, days_ago=2)
    town.public.dispute(town.links.share(lupita.id).token, old.id, reason="NOT_ME")

    board = _board(town)

    assert [bucket.cents for bucket in board.aging] == [0, 0, 0, 7_000]
    assert (board.disputed_count, board.disputed_cents) == (1, 5_000)


def test_los_dias_se_cuentan_en_el_calendario_del_negocio(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    town.at(TODAY - timedelta(days=8), 23, 50)
    town.world.customers.record_debt(
        EMPLOYEE, customer_id=lupita.id, concept="Pan", amount_cents=1_000
    )
    town.at(TODAY, 0, 5)

    [debtor] = _board(town).top_debtors

    assert debtor.age_days == 8, "ocho días de calendario, aunque falten minutos para completarlos"


# --- La fecha de la nota abierta más vieja ---------------------------------------------


def test_la_fecha_de_la_nota_mas_vieja_sigue_a_anotar_saldar_cancelar_y_perdonar(
    town: Town,
) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")

    def oldest() -> int | None:
        return town.ledger.customers[lupita.id].oldest_open_debt_at

    assert oldest() is None
    first = _note(town, lupita, 4_000, days_ago=30)
    second = _note(town, lupita, 3_000, days_ago=20)
    third = _note(town, lupita, 2_000, days_ago=10)
    fourth = _note(town, lupita, 3_000, days_ago=5)
    assert oldest() == first.created_at, "anotar otra más nueva no la mueve"

    _pay(town, [second])
    assert oldest() == first.created_at, "saldar una que no es la más vieja no la mueve"
    _pay(town, [first])
    assert oldest() == third.created_at, "saldar la más vieja pasa a la siguiente"

    town.world.customers.cancel_debt(OWNER, third.id)
    assert oldest() == fourth.created_at

    partial = town.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=1_000, channel="QR"
    )
    town.pay(partial)
    assert oldest() == fourth.created_at, "un abono no cierra la nota"
    town.world.customers.forgive_debt(OWNER, fourth.id)
    assert oldest() is None, "sin notas abiertas no queda fecha"

    again = _note(town, lupita, 900)
    assert oldest() == again.created_at
    town.world.customers.settle_outside(EMPLOYEE, again.id)
    assert oldest() is None


def test_un_pago_que_cierra_varias_notas_deja_la_mas_vieja_que_queda(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    first = _note(town, lupita, 4_000, days_ago=30)
    second = _note(town, lupita, 3_000, days_ago=20)
    third = _note(town, lupita, 2_000, days_ago=10)

    _pay(town, [first, second])

    stored = town.ledger.customers[lupita.id]
    assert stored.oldest_open_debt_at == third.created_at
    assert stored.last_paid_at == town.world.now


# --- Quién debe más --------------------------------------------------------------------


def test_quien_debe_mas_son_diez_con_su_edad_y_su_ultimo_pago(town: Town) -> None:
    customers = []
    for number in range(12):
        customer = _customer(town, f"Cliente {number:02d} Ficticio", f"55555501{number:02d}")
        _note(town, customer, 1_000 * (number + 1), days_ago=number)
        customers.append(customer)
    extra = _note(town, customers[11], 500, days_ago=0)
    _pay(town, [extra])

    board = _board(town)

    assert len(board.top_debtors) == 10
    assert [d.customer.balance_cents for d in board.top_debtors] == [
        1_000 * n for n in range(12, 2, -1)
    ]
    top = board.top_debtors[0]
    assert (top.customer.id, top.age_days) == (customers[11].id, 11)
    assert top.customer.last_paid_at == town.world.now
    assert board.top_debtors[1].customer.last_paid_at is None
    view = presenters.dashboard(board, OWNER)["topDebtors"][0]
    assert (view["ageDays"], view["lastPaidAt"]) == (11, town.world.now)
    assert view["customer"]["id"] == customers[11].id, "cada fila abre al cliente"


# --- La semana, el origen y las personas -----------------------------------------------


def test_la_semana_trae_siete_dias_con_lo_fiado_y_lo_cobrado(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    _note(town, lupita, 9_999, days_ago=7)  # fuera de la semana
    in_week = _note(town, lupita, 4_000, days_ago=6)
    cancelled = _note(town, lupita, 700, days_ago=2)
    town.world.customers.cancel_debt(OWNER, cancelled.id)
    today = _note(town, lupita, 1_500)
    _pay(town, [in_week])

    board = _board(town)

    assert [day.date for day in board.week] == [
        (TODAY - timedelta(days=back)).isoformat() for back in range(6, -1, -1)
    ]
    assert board.week[0].noted_cents == 4_000
    assert (board.week[-1].noted_cents, board.week[-1].collected_cents) == (1_500, 4_000)
    assert board.week[4].noted_cents == 0, "lo cancelado no cuenta como fiado"
    assert (board.week_noted_cents, board.week_collected_cents) == (5_500, 4_000)
    assert today.id in town.ledger.debts


def test_una_nota_leida_en_la_semana_con_fecha_de_fuera_no_tumba_el_tablero(
    town: Town, monkeypatch
) -> None:
    """La lectura va por el identificador de la nota y su fecha sale de otra lectura
    del reloj: si no coinciden, la nota se ignora en la semana y el tablero responde."""
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    outside = _note(town, lupita, 9_999, days_ago=7)
    inside = _note(town, lupita, 1_500)
    monkeypatch.setattr(
        town.ledger, "list_debts_created_between", lambda start, end: [outside, inside]
    )

    board = _board(town)

    assert board.week_noted_cents == 1_500
    assert board.week[-1].noted_cents == 1_500
    assert sum(person.noted_count for person in board.people) == 1
    assert board.total_cents == 11_499, "el saldo sí cuenta la nota vieja"


def test_lo_cobrado_se_reparte_por_origen(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    counter, own, payday = (
        _note(town, lupita, cents, days_ago=3) for cents in (1_000, 2_000, 4_000)
    )
    _pay(town, [counter])
    _pay_from_phone(town, lupita, 2_000)
    town.pay(town.world.charges.create_for_payday(lupita.id, created_by="system:payday"))

    board = _board(town)

    assert board.collected_by_origin == {"COUNTER": 1_000, "CUSTOMER": 2_000, "PAYDAY": 4_000}
    assert sum(board.collected_by_origin.values()) == board.week_collected_cents
    assert own.id and payday.id


def test_por_persona_salen_sus_notas_y_sus_cobros_con_etiqueta_y_nunca_el_correo(
    town: Town,
) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    by_owner = _note(town, lupita, 5_000, days_ago=1, by=OWNER)
    by_marta = _note(town, lupita, 3_000, days_ago=1, by=MARTA)
    _note(town, lupita, 1_000, days_ago=1, by=EMPLOYEE)
    _pay(town, [by_owner], by=MARTA)
    # Lo que paga el cliente desde su celular no es cobro de nadie de la tienda.
    _pay_from_phone(town, lupita, 3_000)

    board = _board(town)

    people = {person.label: person for person in board.people}
    assert set(people) == {"Dueña", "Marta Ficticia", "Empleado"}
    marta = people["Marta Ficticia"]
    assert (marta.noted_count, marta.noted_cents) == (1, 3_000)
    assert (marta.charged_count, marta.charged_cents) == (1, 5_000)
    assert (people["Dueña"].noted_cents, people["Dueña"].charged_count) == (5_000, 0)
    assert sum(person.charged_cents for person in board.people) == 5_000
    assert board.people[0].label == "Marta Ficticia", "primero quien más movió"
    text = str(presenters.dashboard(board, OWNER)["people"])
    assert "@" not in text and "usuario-marta" not in text and "dev-owner" not in text
    assert by_marta.created_by_label == "Marta Ficticia"


@pytest.mark.parametrize(
    ("actor", "label"),
    [
        (Actor("u", Role.OWNER), "Dueña"),
        (Actor("u", Role.EMPLOYEE), "Empleado"),
        (Actor("u", Role.EMPLOYEE, name="  Marta   Ficticia "), "Marta Ficticia"),
        (Actor("u", Role.OWNER, email="duena@fiado.example", name=""), "Dueña"),
        (Actor("u", Role.EMPLOYEE, name="marta@fiado.example"), "Empleado"),
        (Actor("u", Role.OWNER, name="N" * 80), "N" * 40),
    ],
)
def test_la_etiqueta_es_el_nombre_de_la_cuenta_o_el_rol(actor: Actor, label: str) -> None:
    assert actor.label == label


# --- CoDi contra «se pagó por fuera» ---------------------------------------------------


def test_de_lo_que_se_cerro_cuanto_fue_codi_y_cuanto_por_fuera(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    month_codi, month_outside, week_codi, week_outside, forgiven, cancelled = (
        _note(town, lupita, cents, days_ago=35)
        for cents in (6_000, 1_000, 3_000, 2_000, 5_000, 800)
    )
    town.at(TODAY - timedelta(days=20), 12)
    _pay(town, [month_codi])
    town.world.customers.settle_outside(EMPLOYEE, month_outside.id)
    town.at(TODAY - timedelta(days=6), 9)
    town.world.customers.settle_outside(MARTA, week_outside.id)
    town.at(TODAY, 12)
    _pay(town, [week_codi])
    # Ni lo perdonado ni lo cancelado entran en la cuenta.
    town.pay(
        town.world.charges.create(EMPLOYEE, customer_id=lupita.id, amount_cents=1_000, channel="QR")
    )
    town.world.customers.forgive_debt(OWNER, forgiven.id)
    town.world.customers.cancel_debt(OWNER, cancelled.id)

    week, month = _board(town).closures

    assert (week.days, week.codi_cents, week.outside_cents, week.outside_count) == (
        7, 4_000, 2_000, 1,
    )  # fmt: skip
    assert (week.codi_percent, week.outside_percent) == (67, 33)
    assert (month.days, month.codi_cents, month.outside_cents, month.outside_count) == (
        30, 10_000, 3_000, 2,
    )  # fmt: skip
    assert (month.codi_percent, month.outside_percent) == (77, 23)
    [closure] = [c for c in town.ledger.outside_closures if c.debt_id == week_outside.id]
    assert (closure.by, closure.by_label, closure.cents) == (
        "usuario-marta",
        "Marta Ficticia",
        2_000,
    )


def test_una_nota_con_abono_y_cierre_por_fuera_cuenta_en_los_dos_lados(town: Town) -> None:
    lupita = _customer(town, "Lupita Ficticia", "5555550101")
    debt = _note(town, lupita, 10_000, days_ago=3)
    town.pay(
        town.world.charges.create(EMPLOYEE, customer_id=lupita.id, amount_cents=2_500, channel="QR")
    )
    town.world.customers.settle_outside(OWNER, debt.id)

    week, _ = _board(town).closures

    assert (week.codi_cents, week.outside_cents) == (2_500, 7_500)
    assert (week.codi_percent, week.outside_percent) == (25, 75)


@pytest.mark.parametrize(
    ("codi", "outside", "percents"),
    [
        (0, 0, (None, None)),
        (100, 0, (100, 0)),
        (0, 100, (0, 100)),
        (1, 2, (33, 67)),
        (2, 1, (67, 33)),
        (1, 1, (50, 50)),
        (999, 1, (100, 0)),
        (10_000_000_00, 1, (100, 0)),
    ],
)
def test_los_porcentajes_son_enteros_y_suman_cien(codi, outside, percents) -> None:
    share = ClosureShare(days=7, codi_cents=codi, outside_cents=outside, outside_count=0)
    assert (share.codi_percent, share.outside_percent) == percents


def test_sin_movimiento_el_tablero_sale_en_ceros(town: Town) -> None:
    view = presenters.dashboard(_board(town), OWNER)

    assert (view["totalCents"], view["owingCustomers"], view["topDebtors"]) == (0, 0, [])
    assert [bucket["cents"] for bucket in view["aging"]] == [0, 0, 0, 0]
    assert len(view["week"]) == 7 and view["people"] == []
    assert view["disputes"] == {"count": 0, "cents": 0}
    assert [c["codiPercent"] for c in view["closures"]] == [None, None]
    assert view["date"] == TODAY.isoformat()
