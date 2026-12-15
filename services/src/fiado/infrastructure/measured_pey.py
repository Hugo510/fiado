"""Mide cada llamada a pey: cuánto tardó y si falló. No cambia lo que devuelve."""

import time
from collections.abc import Callable
from typing import Any

from fiado.application.ports import PaymentGatewayError, PeyGateway
from fiado.application.telemetry import PEY_ERROR, PEY_LATENCY, Telemetry

OPERATIONS = (
    "create_qr",
    "create_push",
    "create_payment_link",
    "list_qr_transactions",
    "get_transaction",
    "list_api_key_transactions",
    "get_payment_link",
    "create_bank_account",
    "get_bank_account",
)


class MeasuredPeyGateway:
    """Envuelve cualquier pasarela de pey. Lo que no es una operación medida pasa tal cual."""

    def __init__(
        self,
        inner: PeyGateway,
        telemetry: Telemetry,
        timer: Callable[[], float] = time.perf_counter,
    ) -> None:
        self._inner = inner
        self._telemetry = telemetry
        self._timer = timer

    def __getattr__(self, name: str) -> Any:
        target = getattr(self._inner, name)
        if name not in OPERATIONS:
            return target

        def measured(*args: Any, **kwargs: Any) -> Any:
            started = self._timer()
            try:
                return target(*args, **kwargs)
            except PaymentGatewayError:
                self._telemetry.count(PEY_ERROR, operation=name)
                raise
            finally:
                elapsed = (self._timer() - started) * 1000
                self._telemetry.duration(PEY_LATENCY, elapsed, operation=name)

        return measured
