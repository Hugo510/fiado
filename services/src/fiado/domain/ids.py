"""Identificadores propios: ordenables por su momento de creación.

Los primeros 10 caracteres son el segundo Unix en hexadecimal, así que una
consulta por rango de llave trae lo creado entre dos momentos sin recorrer nada.
"""

_TIME_DIGITS = 10


def time_ordered_id(moment: int, suffix: str) -> str:
    """`suffix` hace al identificador único y difícil de adivinar."""
    return f"{id_floor(moment)}{suffix}"


def id_floor(moment: int) -> str:
    """El menor prefijo de un identificador creado en `moment` o después."""
    return f"{max(moment, 0):0{_TIME_DIGITS}x}"
