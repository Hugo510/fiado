"""El verificador del invariante vigila la seña del cobro propio del cliente."""

from dataclasses import replace

from fiado.domain.charges import ChargeOrigin
from tests.test_fiado_flow import EMPLOYEE, World


def test_detecta_la_sena_perdida_sobrante_o_cambiada(world: World) -> None:
    customer, _ = world.customer_with_debts(20_000)
    charge = world.charges.create_for_customer(customer.id, channel="QR", amount_cents=5_000)
    ledger = world.ledger
    good = ledger.customers[customer.id]
    assert ledger.violations() == []

    ledger.customers[customer.id] = replace(good, customer_charge_id=None)
    assert any("cobro propio" in problem for problem in ledger.violations())

    ledger.customers[customer.id] = replace(good, customer_charge_id="otro-cobro")
    assert any("cobro propio" in problem for problem in ledger.violations())

    # Un cobro de mostrador no cuenta como propio.
    ledger.customers[customer.id] = good
    world.charges.create(EMPLOYEE, customer_id=customer.id, amount_cents=5_000, channel="QR")
    assert ledger.violations() == []

    ledger.charges[charge.id] = replace(charge, origin=ChargeOrigin.COUNTER)
    assert any("cobro propio" in problem for problem in ledger.violations())
    ledger.charges[charge.id] = charge
