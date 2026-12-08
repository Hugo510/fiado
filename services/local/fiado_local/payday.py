"""Corre el proceso del día de pago en local, con fecha y hora simuladas si se piden.

En AWS lo dispara un programador cada 15 minutos. Aquí se lanza a mano:

    npm run payday                               # una ejecución, a la hora del reloj
    npm run payday -- --at "2026-12-11 10:05"    # mueve el reloj y ejecuta
    npm run payday -- --at "2026-12-11 10:05" --no-run   # solo mueve el reloj
    npm run payday -- --reset-clock              # vuelve a la hora real, sin ejecutar

`--at` es hora local del negocio (STORE_TIMEZONE). El reloj simulado lo
comparte la API local: «Hoy cobran» y las vigencias ven la misma hora. Sigue
avanzando a partir de la hora que se le dio.
"""

import argparse
from dataclasses import asdict
from datetime import datetime

from fiado.application.summary import business_zone
from fiado.entrypoints import bootstrap
from fiado_local.env import load_env, require_local


def parse_moment(text: str, timezone: str) -> int:
    """`AAAA-MM-DD HH:MM` (o con `T`), en la zona del negocio, a segundos Unix."""
    try:
        local = datetime.fromisoformat(text.strip())
    except ValueError:
        raise SystemExit(f"No entiendo la fecha {text!r}. Usa AAAA-MM-DD HH:MM.") from None
    if local.tzinfo is None:
        local = local.replace(tzinfo=business_zone(timezone))
    return int(local.timestamp())


def main() -> None:
    parser = argparse.ArgumentParser(description="Corre el proceso del día de pago en local.")
    parser.add_argument("--at", help="Fecha y hora simuladas, hora local del negocio")
    parser.add_argument("--no-run", action="store_true", help="Solo mueve el reloj")
    parser.add_argument("--reset-clock", action="store_true", help="Vuelve a la hora real")
    arguments = parser.parse_args()

    load_env()
    require_local()
    clock = bootstrap.simulated_clock()
    if (arguments.at or arguments.reset_clock) and clock is None:
        raise SystemExit(
            f"Falta {bootstrap.SIMULATED_CLOCK_VARIABLE} en .env.local (ver .env.example)."
        )
    timezone = bootstrap.settings().current().timezone
    if arguments.reset_clock and clock is not None:
        clock.reset()
        print("El reloj volvió a la hora real.")
        return
    if arguments.at and clock is not None:
        clock.set_to(parse_moment(arguments.at, timezone))
    now = datetime.fromtimestamp(bootstrap._clock(), tz=business_zone(timezone))
    print(f"Reloj: {now:%Y-%m-%d %H:%M} ({timezone})")
    if arguments.no_run:
        return
    # Igual que la Lambda: primero vence los cobros caducados del negocio.
    expired = bootstrap.charges().sweep_all_expired()
    print(f"Cobros vencidos: {expired}")
    report = bootstrap.paydays().run()
    print("Día de pago:", ", ".join(f"{key}={value}" for key, value in asdict(report).items()))


if __name__ == "__main__":
    main()
