"""Secretos leídos de variables de entorno. Solo para desarrollo local.

En local los valores salen de `.env.local`, que git ignora. En AWS los
secretos nunca van en variables de entorno: `bootstrap` impide usar este
adaptador dentro de Lambda.
"""

import os

from fiado.infrastructure.secrets import PLACEHOLDER, SecretNotConfigured


class EnvSecret:
    def __init__(self, variable: str) -> None:
        self._variable = variable

    def __call__(self) -> str:
        value = os.environ.get(self._variable, "").strip()
        if not value or value == PLACEHOLDER:
            raise SecretNotConfigured(f"Falta {self._variable} en .env.local")
        return value
