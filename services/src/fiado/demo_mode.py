"""`DEMO_MODE`: la tienda de demostración es un despliegue aparte, nunca un ajuste.

La variable se fija al desplegar (contexto `demoMode` de CDK) y en local al
arrancar. Nada la cambia en caliente. Este módulo solo sabe leerla: todo lo que
la demostración hace vive en el paquete `fiado.demo`, que se niega a cargarse
si no está activa.
"""

import os
from collections.abc import Mapping

DEMO_MODE_VARIABLE = "DEMO_MODE"
DEMO_STORE_ID = "tienda-de-demostracion"
"""El único negocio que puede existir en un despliegue de demostración."""
DEMO_STORE_NAME = "Abarrotes de Demostración"

_ON = {"1", "true"}
_OFF = {"", "0", "false"}


class InvalidDemoMode(RuntimeError):
    """`DEMO_MODE` tiene un valor que no es encendido ni apagado."""


class DemoModeDisabled(ImportError):
    """Se intentó usar la demostración en un despliegue que no es el de demostración."""


class DemoStoreMismatch(RuntimeError):
    """`DEMO_MODE` está activo y el negocio configurado no es el de demostración."""


def demo_mode_enabled(environ: Mapping[str, str] | None = None) -> bool:
    raw = (os.environ if environ is None else environ).get(DEMO_MODE_VARIABLE, "")
    value = raw.strip().lower()
    if value in _ON:
        return True
    if value in _OFF:
        return False
    # Un valor a medias no enciende ni apaga nada en silencio.
    raise InvalidDemoMode(f"{DEMO_MODE_VARIABLE}={raw!r} no es válido: usa 1 o déjala vacía")


def require_demo_store(store_id: str) -> None:
    """Segundo candado: con `DEMO_MODE` activo solo se atiende al negocio de demostración."""
    if store_id != DEMO_STORE_ID:
        raise DemoStoreMismatch(
            f"{DEMO_MODE_VARIABLE} está activo y el negocio no es {DEMO_STORE_ID!r}: "
            "la aplicación no arranca"
        )
