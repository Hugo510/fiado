"""Lambda del día de pago: la dispara el programador cada 15 minutos.

Cada ejecución vence los cobros caducados del negocio, avanza las fechas
pasadas y manda las solicitudes automáticas que tocan en ese momento. A un
celular del rango de la siembra (55 0000 01xx) no le manda nada: lo deja en el
registro como `payday_seed_phone_blocked`. En los registros solo van cuentas,
nunca nombres ni celulares. Si falla, el
programador reintenta y lo que no pudo entregar queda en su cola de fallos.
"""

from dataclasses import asdict
from typing import Any

from aws_lambda_powertools import Logger

from fiado.application.telemetry import (
    EXCEPTIONS_OPEN_OVER_ONE_DAY,
    PAYDAY_PUSH_FAILED,
    PAYDAY_PUSH_SENT,
)
from fiado.entrypoints import bootstrap, tenancy

ONE_DAY_SECONDS = 24 * 60 * 60

logger = Logger(service="fiado-payday")


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    """Atiende a cada negocio por separado: primero el de la instalación."""
    total: dict[str, Any] = {}
    for store_id in bootstrap.served_store_ids():
        with tenancy.use_store(store_id):
            summary = _run_store()
        for name, value in summary.items():
            if isinstance(value, int) and not isinstance(value, bool):
                total[name] = total.get(name, 0) + value
            else:
                total.setdefault(name, value)  # la fecha y la hora: las de la instalación
    telemetry = bootstrap.telemetry()
    # Siempre se emiten, también en cero: una alarma distingue «nada que mandar» de «no corrió».
    telemetry.count(PAYDAY_PUSH_SENT, total.get("sent", 0))
    telemetry.count(PAYDAY_PUSH_FAILED, total.get("failed", 0))
    # Esta función es lo único que corre sola: aquí se mide lo que lleva más de un día sin revisar.
    telemetry.count(EXCEPTIONS_OPEN_OVER_ONE_DAY, total.get("stale_exceptions", 0))
    logger.info("payday_run", extra=total)
    return total


def _run_store() -> dict[str, Any]:
    # Primero se sueltan los cobros caducados de todo el negocio: lo que apartaban
    # vuelve a estar disponible antes de mandar las solicitudes de hoy.
    expired = bootstrap.charges().sweep_all_expired()
    registered = bootstrap.registered_store()
    if registered is not None and not registered.bank_account.can_collect:
        # Sin cuenta activa la tienda fía pero no cobra: hoy no sale ninguna solicitud.
        report: dict[str, Any] = {}
    else:
        report = asdict(bootstrap.paydays().run())
        if report["seed_blocked"]:
            logger.warning(
                "payday_seed_phone_blocked",
                extra={"store_id": tenancy.current_store_id(), "count": report["seed_blocked"]},
            )
    stale = bootstrap.ledger().count_open_exceptions(before=bootstrap.now() - ONE_DAY_SECONDS)
    return report | {"stale_exceptions": stale, "expired_charges": expired}
