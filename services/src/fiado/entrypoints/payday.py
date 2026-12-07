"""Lambda del día de pago: la dispara el programador cada 15 minutos.

Cada ejecución avanza las fechas pasadas y manda las solicitudes automáticas
que tocan en ese momento. En los registros solo van cuentas, nunca nombres ni
celulares. Si falla, el programador reintenta y lo que no pudo entregar queda
en su cola de fallos.
"""

from dataclasses import asdict
from typing import Any

from aws_lambda_powertools import Logger

from fiado.entrypoints import bootstrap

logger = Logger(service="fiado-payday")


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    report = asdict(bootstrap.paydays().run())
    logger.info("payday_run", extra=report)
    return report
