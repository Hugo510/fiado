"""Lectura de secretos en ejecución desde AWS Secrets Manager."""

from aws_lambda_powertools.utilities import parameters

# Valor con el que CDK crea los contenedores. El valor real se carga a mano.
PLACEHOLDER = "PENDIENTE"
DEFAULT_MAX_AGE_SECONDS = 300


class SecretNotConfigured(RuntimeError):
    """El secreto existe pero todavía no tiene su valor real."""


class SecretsManagerSecret:
    """Secreto leído bajo demanda y cacheado en memoria entre invocaciones."""

    def __init__(self, secret_id: str, *, max_age_seconds: int = DEFAULT_MAX_AGE_SECONDS) -> None:
        self._secret_id = secret_id
        self._max_age = max_age_seconds

    def __call__(self) -> str:
        value = parameters.get_secret(self._secret_id, max_age=self._max_age)
        if not isinstance(value, str) or not value.strip() or value.strip() == PLACEHOLDER:
            raise SecretNotConfigured(f"Falta cargar el valor del secreto {self._secret_id}")
        return value.strip()
