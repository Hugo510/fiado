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


class CreditLimitExceeded(Conflict):
    """La nota dejaría el saldo del cliente arriba de su límite de crédito."""

    code = "CREDIT_LIMIT_EXCEEDED"

    def __init__(self, *, available_cents: int) -> None:
        pesos = f"${available_cents // 100:,}.{available_cents % 100:02d}"
        super().__init__(f"Pasa el límite. Le quedan {pesos}.")
        self.available_cents = available_cents


class TooManyRequests(DomainError):
    """Se pasó un límite de llamadas. `retry_after` son los segundos que faltan."""

    code = "RATE_LIMITED"

    def __init__(self, message: str, *, retry_after: int) -> None:
        super().__init__(message)
        self.retry_after = max(1, retry_after)
