"""Configuración del negocio que el dueño puede cambiar desde Ajustes."""

from dataclasses import dataclass, replace

from fiado.domain.charges import DEFAULT_MIN_PARTIAL_CENTS
from fiado.domain.errors import ValidationError
from fiado.domain.links import DEFAULT_LINK_IDLE_DAYS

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

    def changed(
        self, *, public_account_enabled: object, min_partial_cents: object
    ) -> "StoreSettings":
        """Aplica lo que el dueño mandó. `None` deja el valor como está."""
        updated = self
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
        return updated
