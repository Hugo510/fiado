"""Lo que la demostración no deja hacer con un cobro nuevo.

- La solicitud al celular solo sale a los números de una lista que se pasa al
  desplegar. Vacía por defecto: entonces ninguna sale, tampoco la del día de pago.
- Un tope diario de cobros, para no agotar el límite de llamadas de pey.
"""

from collections.abc import Callable, Iterable

from fiado.application.ports import Ledger
from fiado.domain.customers import Customer
from fiado.domain.errors import Conflict, TooManyRequests
from fiado.domain.payments import Channel

DEFAULT_DAILY_CHARGE_LIMIT = 200
PUSH_ALLOWLIST_VARIABLE = "DEMO_PUSH_ALLOWLIST"
DAILY_CHARGE_LIMIT_VARIABLE = "DEMO_DAILY_CHARGE_LIMIT"
_DAY = 24 * 60 * 60
_COUNTER_SUBJECT = "DEMO"
_COUNTER_ACTION = "charges-day"


class DemoPushNotAllowed(Conflict):
    code = "DEMO_PUSH_NOT_ALLOWED"

    def __init__(self) -> None:
        super().__init__(
            "En la tienda de demostración la solicitud al celular está apagada: "
            "solo sale a celulares autorizados. Cobra con código."
        )


class DemoDailyLimitReached(TooManyRequests):
    code = "DEMO_DAILY_LIMIT"

    def __init__(self, *, retry_after: int) -> None:
        super().__init__(
            "La demostración llegó a su tope de cobros de hoy. "
            "Puedes simular el pago de un cobro que ya exista o volver mañana.",
            retry_after=retry_after,
        )


def parse_push_allowlist(raw: str | None) -> frozenset[str]:
    """Celulares de 10 dígitos separados por comas. Lo que no lo sea es un error
    de configuración: no se ignora en silencio."""
    phones = [part.strip() for part in (raw or "").split(",") if part.strip()]
    for phone in phones:
        if len(phone) != 10 or not phone.isdigit():
            raise ValueError(f"{PUSH_ALLOWLIST_VARIABLE} debe traer celulares de 10 dígitos")
    return frozenset(phones)


def parse_daily_limit(raw: str | None) -> int:
    if not (raw or "").strip():
        return DEFAULT_DAILY_CHARGE_LIMIT
    limit = int(raw)  # type: ignore[arg-type]
    if limit < 1:
        raise ValueError(f"{DAILY_CHARGE_LIMIT_VARIABLE} debe ser un entero mayor a cero")
    return limit


class DemoChargeGuard:
    """Se llama antes de crear cada cobro nuevo, de cualquier origen."""

    def __init__(
        self,
        *,
        ledger: Ledger,
        clock: Callable[[], int],
        push_allowlist: Iterable[str] = (),
        daily_limit: int = DEFAULT_DAILY_CHARGE_LIMIT,
    ) -> None:
        self._ledger = ledger
        self._clock = clock
        self._push_allowlist = frozenset(push_allowlist)
        self._daily_limit = daily_limit

    def __call__(self, channel: Channel, customer: Customer) -> None:
        # Primero el celular: una solicitud rechazada no gasta el tope del día.
        if channel is Channel.PUSH and customer.phone not in self._push_allowlist:
            raise DemoPushNotAllowed()
        now = self._clock()
        day_start = now - now % _DAY
        count = self._ledger.count_hit(
            _COUNTER_SUBJECT,
            _COUNTER_ACTION,
            window_start=day_start,
            expires_at=day_start + 2 * _DAY,
        )
        if count > self._daily_limit:
            raise DemoDailyLimitReached(retry_after=day_start + _DAY - now)
