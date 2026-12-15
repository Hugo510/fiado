"""CLABE: 18 dígitos, el último es de control.

El dígito de control sale de los primeros 17: cada uno se multiplica por su
peso (3, 7, 1, repetidos), se toma el último dígito de cada producto, se suman
y el control es lo que falta para la siguiente decena.
"""

from fiado.domain.errors import ValidationError

CLABE_LENGTH = 18
_WEIGHTS = (3, 7, 1)


def control_digit(first_seventeen: str) -> int:
    total = sum(
        (int(digit) * _WEIGHTS[index % 3]) % 10 for index, digit in enumerate(first_seventeen)
    )
    return (10 - total % 10) % 10


def is_valid_clabe(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == CLABE_LENGTH
        and value.isascii()
        and value.isdigit()
        and control_digit(value[:17]) == int(value[17])
    )


def require_clabe(value: object) -> str:
    """La CLABE sin espacios ni guiones, o el error que la pantalla muestra."""
    text = "".join(str(value).split()).replace("-", "") if isinstance(value, str) else ""
    if len(text) != CLABE_LENGTH or not (text.isascii() and text.isdigit()):
        raise ValidationError("La CLABE son 18 dígitos.", "INVALID_CLABE")
    if not is_valid_clabe(text):
        raise ValidationError(
            "Esa CLABE no es válida: revisa los dígitos, alguno está mal.", "INVALID_CLABE"
        )
    return text


def last_four(clabe: str) -> str:
    return clabe[-4:]
