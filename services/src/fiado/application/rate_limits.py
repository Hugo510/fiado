"""Límites de llamadas por sujeto, con contadores que caducan solos."""

from collections.abc import Callable
from dataclasses import dataclass

from fiado.application.ports import Ledger
from fiado.domain.errors import TooManyRequests

_TTL_MARGIN_SECONDS = 60


@dataclass(frozen=True, slots=True)
class Limit:
    action: str
    max_calls: int
    window_seconds: int


PUBLIC_READS = Limit("read", 60, 60)
"""Lecturas de Mi cuenta por cliente, y comprobaciones por comprobante: 60 por minuto."""
NEW_CHARGES = Limit("charge", 5, 10 * 60)
NEW_CHARGES_PER_DAY = Limit("charge-day", 20, 24 * 60 * 60)
"""Cobros nuevos que un cliente crea desde Mi cuenta: 5 cada 10 minutos y 20 al
día (ventanas fijas de 24 horas en UTC). Repetir el mismo cobro no cuenta."""
CHARGE_CHECKS = Limit("verify", 10, 10 * 60)
"""«Ya pagué, revisar»: cada una pregunta a pey. 10 cada 10 minutos por cliente."""


PAYDAY_CHANGES = Limit("payday", 10, 10 * 60)
"""Cambios al día de pago desde Mi cuenta: 10 cada 10 minutos por cliente."""


NEW_DISPUTES_PER_DAY = Limit("dispute-day", 5, 24 * 60 * 60)
"""«No reconozco esta nota»: 5 al día por cliente (ventana fija de 24 horas en UTC)."""


class RateLimiter:
    def __init__(self, *, ledger: Ledger, clock: Callable[[], int]) -> None:
        self._ledger = ledger
        self._clock = clock

    def hit(self, subject: str, limit: Limit) -> None:
        """Cuenta la llamada. `TooManyRequests` con la espera si ya se pasó el límite."""
        now = self._clock()
        window_start = now - now % limit.window_seconds
        window_end = window_start + limit.window_seconds
        count = self._ledger.count_hit(
            subject,
            limit.action,
            window_start=window_start,
            expires_at=window_end + _TTL_MARGIN_SECONDS,
        )
        if count > limit.max_calls:
            raise TooManyRequests(
                "Demasiados intentos. Espera un momento y vuelve a intentar.",
                retry_after=window_end - now,
            )
