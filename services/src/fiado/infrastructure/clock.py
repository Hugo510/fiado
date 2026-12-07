"""El reloj como adaptador: el del sistema y uno simulado para desarrollo local.

Los casos de uso reciben el reloj como una función que devuelve segundos
Unix. El simulado guarda en un archivo cuánto está adelantado o atrasado
respecto al del sistema, para que la API local y los comandos (día de pago,
emisor de avisos) vean la misma hora aunque corran en procesos distintos.
"""

import json
import time
from pathlib import Path


def system_clock() -> int:
    return int(time.time())


class SimulatedClock:
    """Hora del sistema más un desfase guardado en `path`. Sin archivo, la hora real.

    Solo para desarrollo local: quien lo construye debe negarse dentro de Lambda.
    """

    def __init__(self, path: Path) -> None:
        self._path = path

    def __call__(self) -> int:
        return system_clock() + self.offset_seconds()

    def offset_seconds(self) -> int:
        try:
            return int(json.loads(self._path.read_text(encoding="utf-8"))["offsetSeconds"])
        except (FileNotFoundError, ValueError, KeyError, TypeError):
            return 0

    def set_to(self, moment: int) -> None:
        """Desde ahora el reloj marca `moment` y sigue avanzando."""
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps({"offsetSeconds": moment - system_clock()}), encoding="utf-8"
        )
        temporary.replace(self._path)

    def reset(self) -> None:
        self._path.unlink(missing_ok=True)
