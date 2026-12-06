from decimal import Decimal

import pytest

from fiado.domain.money import InvalidAmount, cents_to_pesos, pesos_to_cents


@pytest.mark.parametrize(
    ("pesos", "cents"),
    [(150, 15000), (150.5, 15050), (0.01, 1), (150.1, 15010), ("19.99", 1999), (0, 0)],
)
def test_pesos_a_centavos_enteros(pesos: object, cents: int) -> None:
    assert pesos_to_cents(pesos) == cents


@pytest.mark.parametrize("pesos", [0.001, 10.005, -1, "abc", None, True, float("nan")])
def test_rechaza_montos_que_no_son_centavos_enteros(pesos: object) -> None:
    with pytest.raises(InvalidAmount):
        pesos_to_cents(pesos)


def test_centavos_a_pesos_con_dos_decimales() -> None:
    assert cents_to_pesos(15050) == Decimal("150.50")
    assert cents_to_pesos(1) == Decimal("0.01")


@pytest.mark.parametrize("cents", [-1, 1.5, True])
def test_centavos_deben_ser_enteros_no_negativos(cents: object) -> None:
    with pytest.raises(InvalidAmount):
        cents_to_pesos(cents)
