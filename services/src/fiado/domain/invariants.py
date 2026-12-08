"""Invariante de saldos: lo que deben cuadrar clientes, notas y cobros pendientes.

Es una función pura sobre una foto de la libreta. Las pruebas de integración la
corren al terminar cada caso; `fiado_local.invariant` la corre sobre la tabla local.
"""

from collections import defaultdict
from collections.abc import Iterable

from fiado.domain.charges import Charge, ChargeOrigin, ChargeStatus
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, DebtStatus
from fiado.domain.receipts import Receipt


def balance_violations(
    customers: Iterable[Customer],
    debts: Iterable[Debt],
    charges: Iterable[Charge],
    receipts: Iterable[Receipt] = (),
) -> list[str]:
    """Devuelve una frase por cada regla rota. Lista vacía: todo cuadra.

    - El saldo del cliente es la suma de lo que falta de sus notas.
    - Lo apartado del cliente es la suma de lo apartado de sus notas y también
      la suma de sus cobros pendientes.
    - Lo apartado de cada nota es la suma de lo que le asignan los cobros pendientes.
    - Ninguna nota tiene pagado, apartado o perdonado fuera de sus límites.
    - Lo que el cliente tiene en duda es la suma de lo que falta de sus notas en
      duda, y son tantas como dice. Una nota en duda no tiene nada apartado.
    - El disponible guardado de cada nota, que es la condición para apartar, es
      cero si está en duda o cerrada, y si no, monto − pagado − perdonado − apartado.
    - El cobro propio que señala un cliente es su único cobro pendiente creado
      desde Mi cuenta; un cliente sin esa seña no tiene ninguno.
    - La fecha de la nota abierta más vieja que guarda el cliente es la de su
      nota abierta más vieja; sin notas abiertas, no guarda ninguna.
    - El último pago que guarda el cliente es el de su comprobante más reciente.
    - Lo pagado de cada nota es la suma de lo que le aplican los comprobantes:
      no hay pago sin comprobante ni comprobante sin pago. Ningún folio se repite.
    """
    problems: list[str] = []
    remaining: dict[str, int] = defaultdict(int)
    reserved: dict[str, int] = defaultdict(int)
    disputed: dict[str, int] = defaultdict(int)
    disputed_count: dict[str, int] = defaultdict(int)
    reserved_by_debt: dict[str, int] = {}
    known_debts: set[str] = set()
    paid_by_debt: dict[str, int] = {}
    oldest_open: dict[str, int] = {}
    last_paid: dict[str, int] = {}

    for debt in debts:
        known_debts.add(debt.id)
        label = f"nota {debt.id}"
        if min(debt.paid_cents, debt.reserved_cents, debt.forgiven_cents) < 0:
            problems.append(f"{label}: tiene un monto negativo")
        if debt.paid_cents + debt.forgiven_cents + debt.reserved_cents > debt.amount_cents:
            problems.append(f"{label}: pagado, perdonado y apartado pasan de su monto")
        if debt.status is DebtStatus.PAID and debt.paid_cents != debt.amount_cents:
            problems.append(f"{label}: está pagada sin haberse pagado completa")
        if debt.status is DebtStatus.OPEN and debt.paid_cents + debt.forgiven_cents >= (
            debt.amount_cents
        ):
            problems.append(f"{label}: sigue abierta sin nada por pagar")
        if debt.status is DebtStatus.CANCELLED and debt.paid_cents:
            problems.append(f"{label}: está cancelada y tiene pagos")
        if debt.status is DebtStatus.FORGIVEN and (
            debt.paid_cents + debt.forgiven_cents != debt.amount_cents
        ):
            problems.append(f"{label}: lo perdonado no completa su monto")
        if debt.status is not DebtStatus.FORGIVEN and debt.forgiven_cents:
            problems.append(f"{label}: tiene perdonado sin estar perdonada")
        if debt.status is not DebtStatus.OPEN and debt.reserved_cents:
            problems.append(f"{label}: está cerrada y tiene algo apartado")
        if debt.in_dispute and debt.reserved_cents:
            problems.append(f"{label}: está en duda y tiene algo apartado")
        if debt.disputed_at is not None and debt.dispute_reason is None:
            problems.append(f"{label}: está en duda sin motivo")
        if debt.dispute_resolved_at is not None and (
            debt.disputed_at is None or debt.dispute_resolution is None
        ):
            problems.append(f"{label}: tiene una duda resuelta a medias")
        if (
            debt.stored_available_cents is not None
            and debt.stored_available_cents != debt.available_cents
        ):
            problems.append(
                f"{label}: tiene guardado disponible {debt.stored_available_cents} "
                f"y le corresponde {debt.available_cents}"
            )
        if debt.counts_in_balance:
            oldest_open[debt.customer_id] = min(
                debt.created_at, oldest_open.get(debt.customer_id, debt.created_at)
            )
        disputed[debt.customer_id] += debt.disputed_cents
        disputed_count[debt.customer_id] += debt.in_dispute
        paid_by_debt[debt.id] = debt.paid_cents
        remaining[debt.customer_id] += debt.remaining_cents
        reserved[debt.customer_id] += debt.reserved_cents
        reserved_by_debt[debt.id] = debt.reserved_cents

    pending_by_customer: dict[str, int] = defaultdict(int)
    allocated_by_debt: dict[str, int] = defaultdict(int)
    own_pending: dict[str, list[str]] = defaultdict(list)
    for charge in charges:
        allocated = sum(allocation.cents for allocation in charge.allocations)
        if allocated != charge.amount_cents:
            problems.append(f"cobro {charge.id}: sus asignaciones no suman su monto")
        if charge.status is not ChargeStatus.PENDING:
            continue
        pending_by_customer[charge.customer_id] += charge.amount_cents
        if charge.origin is ChargeOrigin.CUSTOMER:
            own_pending[charge.customer_id].append(charge.id)
        for allocation in charge.allocations:
            if allocation.debt_id not in known_debts:
                problems.append(f"cobro {charge.id}: aparta de una nota que no existe")
            allocated_by_debt[allocation.debt_id] += allocation.cents

    for debt_id in known_debts | set(allocated_by_debt):
        if reserved_by_debt.get(debt_id, 0) != allocated_by_debt.get(debt_id, 0):
            problems.append(
                f"nota {debt_id}: tiene apartado {reserved_by_debt.get(debt_id, 0)} y sus "
                f"cobros pendientes le asignan {allocated_by_debt.get(debt_id, 0)}"
            )

    receipted_by_debt: dict[str, int] = defaultdict(int)
    folios: set[str] = set()
    for receipt in receipts:
        if receipt.folio in folios:
            problems.append(f"comprobante {receipt.id}: su folio está repetido")
        folios.add(receipt.folio)
        last_paid[receipt.customer_id] = max(
            receipt.issued_at, last_paid.get(receipt.customer_id, 0)
        )
        for line in receipt.lines:
            receipted_by_debt[line.debt_id] += line.cents
    for debt_id in known_debts | set(receipted_by_debt):
        if paid_by_debt.get(debt_id, 0) != receipted_by_debt.get(debt_id, 0):
            problems.append(
                f"nota {debt_id}: tiene pagado {paid_by_debt.get(debt_id, 0)} y sus "
                f"comprobantes le aplican {receipted_by_debt.get(debt_id, 0)}"
            )

    seen: set[str] = set()
    for customer in customers:
        seen.add(customer.id)
        label = f"cliente {customer.id}"
        if customer.balance_cents != remaining[customer.id]:
            problems.append(
                f"{label}: saldo {customer.balance_cents}, sus notas suman {remaining[customer.id]}"
            )
        if customer.reserved_cents != reserved[customer.id]:
            problems.append(
                f"{label}: apartado {customer.reserved_cents}, "
                f"sus notas suman {reserved[customer.id]}"
            )
        if customer.reserved_cents != pending_by_customer[customer.id]:
            problems.append(
                f"{label}: apartado {customer.reserved_cents}, "
                f"sus cobros pendientes suman {pending_by_customer[customer.id]}"
            )
        if customer.disputed_cents != disputed[customer.id]:
            problems.append(
                f"{label}: en duda {customer.disputed_cents}, "
                f"sus notas en duda suman {disputed[customer.id]}"
            )
        if customer.disputed_count != disputed_count[customer.id]:
            problems.append(
                f"{label}: dice {customer.disputed_count} notas en duda "
                f"y tiene {disputed_count[customer.id]}"
            )
        if customer.oldest_open_debt_at != oldest_open.get(customer.id):
            problems.append(
                f"{label}: guarda como nota abierta más vieja {customer.oldest_open_debt_at} "
                f"y le corresponde {oldest_open.get(customer.id)}"
            )
        if customer.last_paid_at != last_paid.get(customer.id):
            problems.append(
                f"{label}: guarda como último pago {customer.last_paid_at} "
                f"y su comprobante más reciente es de {last_paid.get(customer.id)}"
            )
        if customer.available_cents < 0:
            problems.append(f"{label}: apartado y en duda pasan de su saldo")
        expected = [customer.customer_charge_id] if customer.customer_charge_id else []
        if sorted(own_pending[customer.id]) != expected:
            problems.append(
                f"{label}: señala {len(expected)} cobro propio en curso y tiene "
                f"{len(own_pending[customer.id])} pendientes creados desde Mi cuenta"
            )
    for customer_id in (set(remaining) | set(pending_by_customer)) - seen:
        problems.append(f"cliente {customer_id}: tiene notas o cobros y no existe")
    return problems
