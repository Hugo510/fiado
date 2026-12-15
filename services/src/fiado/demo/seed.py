"""Siembra de la tienda de demostración: «Tienda El Girasol» con pagos simulados.

El escenario vive en `fiado.seeding.girasol`, que también usa `seed:jurado`
para una tienda real (sin pagos simulados). Aquí solo se fija quién anotó y
quién cobró lo sembrado, y que los pagos sí se simulan.
"""

from collections.abc import Callable
from zoneinfo import ZoneInfo

from fiado.domain.roles import Actor, Role
from fiado.seeding.girasol import GirasolSeed, SeedMoment, SeedReport

__all__ = ["EMPLOYEE", "OWNER", "DemoSeed", "SeedMoment", "SeedReport"]

OWNER = Actor("demo-owner", Role.OWNER, name="Dueña")
EMPLOYEE = Actor("demo-employee", Role.EMPLOYEE, name="Toño")
"""Quién anotó y quién cobró lo sembrado. Son etiquetas, no cuentas reales."""


class DemoSeed(GirasolSeed):
    def __init__(
        self,
        *,
        at: Callable[[int], SeedMoment],
        clock: Callable[[], int],
        zone: ZoneInfo,
    ) -> None:
        super().__init__(
            at=at,
            clock=clock,
            zone=zone,
            owner=OWNER,
            employee=EMPLOYEE,
            simulate_payments=True,
        )
