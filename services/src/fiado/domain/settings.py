"""Configuración del negocio que el dueño puede cambiar desde Ajustes."""

from dataclasses import dataclass, replace

from fiado.domain.charges import DEFAULT_MIN_PARTIAL_CENTS
from fiado.domain.errors import ValidationError
from fiado.domain.links import DEFAULT_LINK_IDLE_DAYS
from fiado.domain.payday import (
    DEFAULT_PAYDAY_HOUR,
    DEFAULT_PAYDAY_PUSH_VALIDITY_SECONDS,
    DEFAULT_PAYDAY_RETRY_HOUR,
    PaydayHours,
    require_payday_hours,
)

MAX_MIN_PARTIAL_CENTS = 100_000
"""Tope del abono mínimo ($1,000.00): más alto dejaría a casi nadie poder abonar."""


@dataclass(frozen=True, slots=True)
class StoreSettings:
    store_name: str
    timezone: str
    public_account_enabled: bool = True
    """Mi cuenta encendida para todo el negocio. Apagada, ningún enlace abre."""
    min_partial_cents: int = DEFAULT_MIN_PARTIAL_CENTS
    link_idle_days: int = DEFAULT_LINK_IDLE_DAYS
    payday_hour: int = DEFAULT_PAYDAY_HOUR
    """Hora (zona del negocio) del primer intento del cobro automático."""
    payday_retry_hour: int = DEFAULT_PAYDAY_RETRY_HOUR
    payday_push_validity_seconds: int = DEFAULT_PAYDAY_PUSH_VALIDITY_SECONDS
    """Vigencia de la solicitud automática. Pendiente de confirmar con pey real."""
    payment_link_enabled: bool = False
    """«Crear un link de pago» al cobrar. Apagado mientras no se sepa si pey deja
    quitar la tarjeta de su página de pago; lo enciende el dueño en Ajustes."""

    credit_limits_enabled: bool = True
    """Límite de crédito por cliente. Encendido no cambia nada hasta que la dueña
    le pone límite a alguien; apagado, ningún límite se aplica ni se muestra."""

    @property
    def payday_hours(self) -> PaydayHours:
        return PaydayHours(self.payday_hour, self.payday_retry_hour)

    def changed(
        self,
        *,
        public_account_enabled: object,
        min_partial_cents: object,
        payday_hour: object = None,
        payday_retry_hour: object = None,
        payment_link_enabled: object = None,
        credit_limits_enabled: object = None,
    ) -> "StoreSettings":
        """Aplica lo que el dueño mandó. `None` deja el valor como está."""
        updated = self
        if credit_limits_enabled is not None:
            if not isinstance(credit_limits_enabled, bool):
                raise ValidationError(
                    "Indica si el límite de crédito queda encendido o apagado.",
                    "INVALID_SETTINGS",
                )
            updated = replace(updated, credit_limits_enabled=credit_limits_enabled)
        if payment_link_enabled is not None:
            if not isinstance(payment_link_enabled, bool):
                raise ValidationError(
                    "Indica si el link de pago queda encendido o apagado.", "INVALID_SETTINGS"
                )
            updated = replace(updated, payment_link_enabled=payment_link_enabled)
        if public_account_enabled is not None:
            if not isinstance(public_account_enabled, bool):
                raise ValidationError(
                    "Indica si Mi cuenta queda encendida o apagada.", "INVALID_SETTINGS"
                )
            updated = replace(updated, public_account_enabled=public_account_enabled)
        if min_partial_cents is not None:
            valid = isinstance(min_partial_cents, int) and not isinstance(min_partial_cents, bool)
            if not valid or not 100 <= min_partial_cents <= MAX_MIN_PARTIAL_CENTS:
                raise ValidationError(
                    "El abono mínimo va de $1.00 a $1,000.00.", "INVALID_MIN_PARTIAL"
                )
            updated = replace(updated, min_partial_cents=min_partial_cents)
        if payday_hour is not None or payday_retry_hour is not None:
            hours = require_payday_hours(
                updated.payday_hour if payday_hour is None else payday_hour,
                updated.payday_retry_hour if payday_retry_hour is None else payday_retry_hour,
            )
            updated = replace(updated, payday_hour=hours.first, payday_retry_hour=hours.retry)
        return updated
