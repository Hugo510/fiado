"""Dinero en centavos enteros. La conversión a pesos ocurre solo en los bordes."""

from decimal import Decimal, InvalidOperation

_CENTS_PER_PESO = Decimal(100)


class InvalidAmount(ValueError):
    """El monto no se puede representar como centavos enteros no negativos."""


def pesos_to_cents(pesos: int | float | str | Decimal) -> int:
    """Convierte un monto en pesos (como lo envía pey) a centavos enteros.

    Pasa por `str` para no arrastrar el error binario de los flotantes:
    150.1 se lee como "150.1" y no como 150.09999999999999.
    """
    if isinstance(pesos, bool):
        raise InvalidAmount("El monto no puede ser booleano")
    try:
        cents = Decimal(str(pesos)) * _CENTS_PER_PESO
    except InvalidOperation as error:
        raise InvalidAmount(f"Monto no numérico: {pesos!r}") from error
    if not cents.is_finite() or cents != cents.to_integral_value():
        raise InvalidAmount(f"El monto tiene fracciones de centavo: {pesos!r}")
    if cents < 0:
        raise InvalidAmount(f"El monto es negativo: {pesos!r}")
    return int(cents)


def cents_to_pesos(cents: int) -> Decimal:
    """Convierte centavos enteros a pesos con dos decimales exactos."""
    if isinstance(cents, bool) or not isinstance(cents, int):
        raise InvalidAmount(f"Los centavos deben ser enteros: {cents!r}")
    if cents < 0:
        raise InvalidAmount(f"El monto es negativo: {cents!r}")
    return (Decimal(cents) / _CENTS_PER_PESO).quantize(Decimal("0.01"))
