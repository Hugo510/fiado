"""Lectura de secretos en ejecución desde Parameter Store de AWS Systems Manager."""

from aws_lambda_powertools.utilities import parameters

# Valor que puede cargarse mientras el real no existe (el secreto del webhook
# antes de registrar la dirección en pey).
PLACEHOLDER = "PENDIENTE"
DEFAULT_MAX_AGE_SECONDS = 300


class SecretNotConfigured(RuntimeError):
    """El secreto no existe todavía o no tiene su valor real."""


class ParameterStoreSecret:
    """Parámetro `SecureString` leído bajo demanda y cacheado en memoria entre invocaciones.

    Los parámetros se crean a mano: CloudFormation no crea parámetros cifrados.
    Uno que todavía no existe cuenta igual que uno con el marcador.
    """

    def __init__(self, name: str, *, max_age_seconds: int = DEFAULT_MAX_AGE_SECONDS) -> None:
        self._name = name
        self._max_age = max_age_seconds

    def __call__(self) -> str:
        try:
            value = parameters.get_parameter(self._name, decrypt=True, max_age=self._max_age)
        except parameters.exceptions.GetParameterError as error:
            if "ParameterNotFound" not in str(error):
                raise  # sin permiso o sin red: es una falla, no un secreto pendiente
            raise SecretNotConfigured(f"Falta crear el parámetro {self._name}") from error
        if not isinstance(value, str) or not value.strip() or value.strip() == PLACEHOLDER:
            raise SecretNotConfigured(f"Falta cargar el valor del parámetro {self._name}")
        return value.strip()
