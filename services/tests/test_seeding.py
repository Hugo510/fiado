"""La siembra de «Tienda El Girasol» nunca autoriza el cobro automático.

Un cliente ficticio no pudo dar ese permiso. Con él encendido, el proceso del
día de pago le mandaría una solicitud de cobro a un celular que no es de nadie.
"""

from types import SimpleNamespace
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

import pytest

from fiado.domain.customers import is_seed_phone
from fiado.seeding.girasol import CHELA, CUSTOMERS, GirasolSeed, SeedMoment
from tests.test_fiado_flow import EMPLOYEE, OWNER

NOW = 1_797_357_600  # 15 de diciembre de 2026, mediodía en la Ciudad de México: martes


def _seed(*, simulate_payments: bool) -> tuple[list[SimpleNamespace], MagicMock]:
    """Corre la siembra con casos de uso de mentira que apuntan lo que se les pide."""
    registered: list[SimpleNamespace] = []

    def register(*, name: str, phone: str, consent: bool) -> SimpleNamespace:
        registered.append(SimpleNamespace(id=f"c{len(registered)}", name=name, phone=phone))
        return registered[-1]

    customers = MagicMock()
    customers.register.side_effect = register
    customers.list.side_effect = lambda: list(registered)
    paydays = MagicMock()
    moment = SeedMoment(
        customers=customers,
        paydays=paydays,
        disputes=MagicMock(),
        charges=MagicMock() if simulate_payments else None,
        simulate=MagicMock() if simulate_payments else None,
    )
    GirasolSeed(
        at=lambda _: moment,
        clock=lambda: NOW,
        zone=ZoneInfo("America/Mexico_City"),
        owner=OWNER,
        employee=EMPLOYEE,
        simulate_payments=simulate_payments,
    ).execute()
    return registered, paydays


@pytest.mark.parametrize("simulate_payments", [True, False], ids=["demostracion", "seed:jurado"])
def test_la_siembra_nunca_autoriza_el_cobro_automatico(simulate_payments: bool) -> None:
    registered, paydays = _seed(simulate_payments=simulate_payments)

    assert [customer.phone for customer in registered] == [phone for _, phone in CUSTOMERS]
    # Ninguna llamada que fije un día de pago enciende el cobro automático ni confirma permiso.
    calls = paydays.set_by_store.call_args_list
    assert calls, "el escenario de Chela fija su día de pago"
    for call in calls:
        assert call.kwargs.get("auto_push") is False
        assert call.kwargs.get("consent_confirmed", False) is False
    # Tampoco por el camino del cliente, que cuenta como su consentimiento.
    paydays.set_by_customer.assert_not_called()

    # Chela sigue siendo «le toca pagar hoy»: cada semana, en el día de hoy (martes).
    [chela_call] = calls
    chela = next(customer for customer in registered if customer.phone == CHELA[1])
    assert chela_call.args[1] == chela.id
    assert (chela_call.kwargs["frequency"], chela_call.kwargs["day"]) == ("WEEKLY", 2)


def test_los_celulares_de_la_siembra_caen_en_el_rango_del_candado() -> None:
    assert all(is_seed_phone(phone) for _, phone in CUSTOMERS)
