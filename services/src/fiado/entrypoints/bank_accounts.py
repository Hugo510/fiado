"""Lambda del estado de las cuentas: la dispara EventBridge Scheduler.

Pregunta a pey por las cuentas de las tiendas dadas de alta que siguen en
trámite y guarda su estado. Así el aviso «tu cuenta aún no está activa» se
quita solo, sin que el navegador le pregunte nada a pey. En los registros solo
van cuentas (cuántas), nunca la CLABE ni el identificador de pey.
"""

from dataclasses import asdict
from typing import Any

from aws_lambda_powertools import Logger

from fiado.entrypoints import bootstrap, tenancy

logger = Logger(service="fiado-bank-accounts")


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    if not tenancy.self_service_enabled():
        return {"enabled": False}
    report = asdict(bootstrap.refresh_bank_accounts().execute())
    logger.info("bank_accounts_refreshed", extra=report)
    return {"enabled": True} | report
