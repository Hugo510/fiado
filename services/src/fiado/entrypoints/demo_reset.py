"""Lambda del restablecimiento nocturno de la tienda de demostración.

Solo existe en el despliegue de demostración: la plantilla normal no la crea,
y aquí mismo se niega a cargarse sin `DEMO_MODE`. Borra lo del negocio de
demostración y lo vuelve a sembrar; en los registros solo van cuentas.
"""

import os
from typing import Any

from aws_lambda_powertools import Logger

from fiado.demo_mode import DemoModeDisabled
from fiado.entrypoints import bootstrap

logger = Logger(service="fiado-demo-reset")


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    if not bootstrap.demo_mode():
        raise DemoModeDisabled("El restablecimiento solo corre en la tienda de demostración.")
    # Nombra el negocio configurado: si no es el de demostración, se niega.
    report = bootstrap.reset_demo().execute(os.environ["STORE_ID"])
    summary = {
        "deleted": report.deleted,
        "customers": report.seeded.customers,
        "debts": report.seeded.debts,
        "payments": report.seeded.payments,
    }
    logger.info("demo_reset", extra=summary)
    return summary
