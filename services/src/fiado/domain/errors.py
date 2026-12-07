"""Errores del dominio. Cada uno lleva un código estable que la API devuelve tal cual."""


class DomainError(Exception):
    """Regla del negocio que no se cumple. El mensaje es apto para mostrarse."""

    code = "DOMAIN_ERROR"

    def __init__(self, message: str, code: str | None = None) -> None:
        super().__init__(message)
        if code:
            self.code = code


class ValidationError(DomainError):
    """Los datos recibidos no son válidos."""

    code = "INVALID_INPUT"


class NotFound(DomainError):
    code = "NOT_FOUND"


class Forbidden(DomainError):
    code = "FORBIDDEN"


class Conflict(DomainError):
    """El estado actual no permite la operación (por ejemplo, la deuda ya se está cobrando)."""

    code = "CONFLICT"


class TooManyRequests(DomainError):
    """Se pasó un límite de llamadas. `retry_after` son los segundos que faltan."""

    code = "RATE_LIMITED"

    def __init__(self, message: str, *, retry_after: int) -> None:
        super().__init__(message)
        self.retry_after = max(1, retry_after)
