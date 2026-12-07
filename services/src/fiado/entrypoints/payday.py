"""Lambda del día de pago: la dispara el programador cada 15 minutos.

Cada ejecución avanza las fechas pasadas y manda las solicitudes automáticas
que tocan en ese momento. En los registros solo van cuentas, nunca nombres ni
celulares. Si falla, el programador reintenta y lo que no pudo entregar queda
en su cola de fallos.
"""

from dataclasses import asdict
from typing import Any

from aws_lambda_powertools import Logger

from fiado.application.telemetry import (
    EXCEPTIONS_OPEN_OVER_ONE_DAY,
    PAYDAY_PUSH_FAILED,
    PAYDAY_PUSH_SENT,
)
from fiado.entrypoints import bootstrap

ONE_DAY_SECONDS = 24 * 60 * 60

logger = Logger(service="fiado-payday")


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    report = bootstrap.paydays().run()
    telemetry = bootstrap.telemetry()
    # Siempre se emiten, también en cero: una alarma distingue «nada que mandar» de «no corrió».
    telemetry.count(PAYDAY_PUSH_SENT, report.sent)
    telemetry.count(PAYDAY_PUSH_FAILED, report.failed)
    # Esta función es lo único que corre sola: aquí se mide lo que lleva más de un día sin revisar.
    stale = bootstrap.ledger().count_open_exceptions(before=bootstrap.now() - ONE_DAY_SECONDS)
    telemetry.count(EXCEPTIONS_OPEN_OVER_ONE_DAY, stale)
    summary = asdict(report) | {"stale_exceptions": stale}
    logger.info("payday_run", extra=summary)
    return summary
