"""Llave de orden de los avisos de mostrador."""

import time
from datetime import UTC, datetime

EVENT_PREFIX = "EVT#"


def event_sort_key(at: int, subject: str, *, millis: int | None = None) -> str:
    """`EVT#<segundo>#<milésimas>-<sujeto>`.

    El segundo es el del reloj de la aplicación, que en local puede ser simulado.
    Las milésimas salen del reloj del sistema y solo ordenan los avisos de un
    mismo segundo en el orden en que se escribieron: dos pagos seguidos se
    anuncian en el orden en que llegaron. Entre procesos distintos es un orden
    aproximado; quien consulta pide con unos segundos de traslape.
    """
    moment = datetime.fromtimestamp(at, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    fraction = time.time_ns() // 1_000_000 % 1000 if millis is None else millis
    return f"{EVENT_PREFIX}{moment}#{fraction:03d}-{subject}"
