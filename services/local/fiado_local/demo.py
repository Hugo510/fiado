"""La tienda de demostración en local: restablecer y sembrar.

    npm run demo:reset

Usa el mismo caso de uso que el botón «Restablecer la demostración» y que el
restablecimiento nocturno. Solo corre con el entorno de demostración
(`npm run dev:demo` lo prepara): sin `DEMO_MODE` se niega.
"""

import os
import sys

from fiado_local.env import load_env, require_local


def main() -> int:
    load_env()
    require_local()
    from fiado.demo_mode import demo_mode_enabled

    if not demo_mode_enabled():
        print(
            "Este entorno no es el de demostración. Arranca `npm run dev:demo` "
            "y usa `npm run demo:reset`.",
            file=sys.stderr,
        )
        return 2
    from fiado.entrypoints import bootstrap

    report = bootstrap.reset_demo().execute(os.environ["STORE_ID"])
    seeded = report.seeded
    print(
        f"[demo] Restablecida: {seeded.customers} clientes, {seeded.debts} notas "
        f"y {seeded.payments} pagos simulados (se borraron {report.deleted} renglones)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
