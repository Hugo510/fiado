"""Tienda de demostración: pagos simulados, siembra y restablecimiento.

Este paquete se niega a cargarse si `DEMO_MODE` no está activo. No es el
candado del simulador de pey (que se niega a existir dentro de Lambda): la
demostración sí corre en Lambda, pero solo en su propio despliegue.
"""

from fiado.demo_mode import DEMO_MODE_VARIABLE, DemoModeDisabled, demo_mode_enabled

if not demo_mode_enabled():
    raise DemoModeDisabled(
        f"fiado.demo solo existe con {DEMO_MODE_VARIABLE} activo: "
        "este despliegue no es la tienda de demostración"
    )
