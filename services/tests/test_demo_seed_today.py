"""El pago «de hace un rato» de la siembra siempre cae en el día de hoy del negocio."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

ZONE = ZoneInfo("America/Mexico_City")


def _moment(hour: int, minute: int, second: int = 0) -> int:
    return int(datetime(2026, 12, 11, hour, minute, second, tzinfo=ZONE).timestamp())


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        (_moment(15, 30), _moment(14, 30)),  # de día: hace una hora
        (_moment(1, 0), _moment(0, 0)),
        (_moment(0, 25), _moment(0, 0)),  # primera hora: hace una hora fue ayer
        (_moment(0, 0, 30), _moment(0, 0)),
    ],
)
def test_hace_una_hora_sin_salirse_de_hoy(
    monkeypatch: pytest.MonkeyPatch, now: int, expected: int
) -> None:
    monkeypatch.setenv("DEMO_MODE", "1")  # el paquete de demostración solo carga así
    from fiado.demo.seed import DemoSeed

    seed = DemoSeed(at=lambda _: pytest.fail("no siembra"), clock=lambda: now, zone=ZONE)

    assert seed._earlier_today(now) == expected
