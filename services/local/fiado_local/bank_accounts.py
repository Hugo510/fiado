"""Lo que harían Banxico y el programador con las cuentas de las tiendas dadas de alta.

    npm run bank -- active     las cuentas en trámite quedan activas
    npm run bank -- error      quedan con error
    npm run bank -- refresh    solo corre el proceso que pregunta a pey

Cambia el estado en el simulador de pey y corre el mismo caso de uso que la
Lambda de cuentas: la aplicación se entera igual que en AWS.
"""

import argparse

from fiado_local.env import load_env, require_local


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="bank")
    parser.add_argument("action", choices=("active", "error", "refresh"))
    arguments = parser.parse_args(argv)
    load_env()
    require_local()
    from fiado.domain.stores import CodiStatus
    from fiado.entrypoints import bootstrap
    from fiado.infrastructure.pey_simulator import SimulatedPeyGateway

    gateway = bootstrap.pey_gateway()
    if arguments.action != "refresh":
        if not isinstance(gateway, SimulatedPeyGateway):
            print("Solo el simulador deja cambiar el estado de una cuenta.")
            return 2
        status = CodiStatus.ACTIVE if arguments.action == "active" else CodiStatus.ERROR
        message = None if status is CodiStatus.ACTIVE else "La cuenta fue rechazada (simulado)"
        for store_id in bootstrap.store_directory().awaiting_activation():
            store = bootstrap.store_directory().get(store_id)
            if store is not None:
                gateway.set_bank_account_status(store.bank_account.pey_id, status, message)
    report = bootstrap.refresh_bank_accounts().execute()
    print(
        f"[bank] {report.checked} cuentas revisadas: {report.activated} activas, "
        f"{report.failed} con error, {report.unreachable} sin respuesta de pey."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
