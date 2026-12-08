"""Carga de `.env.local` y guardas del entorno local."""

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = REPO_ROOT / ".env.local"
ENV_FILE_VARIABLE = "FIADO_ENV_FILE"
"""Otro archivo de entorno, relativo a la raíz. Lo usa el segundo entorno local,
el de la tienda de demostración (`npm run dev:demo`)."""
LOCAL = "local"
# Apuntarían a una cuenta real; en local no deben existir.
REAL_AWS_VARIABLES = ("AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_DEFAULT_PROFILE")


class NotLocalEnvironment(RuntimeError):
    """Se intentó usar una herramienta de desarrollo fuera del entorno local."""


def parse_env(text: str) -> dict[str, str]:
    """Lee líneas `CLAVE=valor`. Ignora comentarios y líneas vacías."""
    values: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key.strip()] = value
    return values


def env_file() -> Path:
    chosen = os.environ.get(ENV_FILE_VARIABLE, "").strip()
    if not chosen:
        return ENV_FILE
    path = Path(chosen)
    return path if path.is_absolute() else REPO_ROOT / path


def load_env(path: Path | None = None) -> None:
    """Pasa `.env.local` al entorno del proceso. El archivo manda sobre el entorno.

    Así las credenciales ficticias de DynamoDB Local sustituyen a cualquier
    credencial real de AWS que hubiera en la terminal.
    """
    path = path or env_file()
    if not path.exists():
        raise FileNotFoundError(
            f"No existe {path.name}. Copia .env.example a .env.local y ajusta los valores."
        )
    for key, value in parse_env(path.read_text(encoding="utf-8")).items():
        os.environ[key] = value
    for variable in REAL_AWS_VARIABLES:
        os.environ.pop(variable, None)
    # Las rutas relativas del archivo se resuelven desde la raíz del repositorio.
    for variable in ("PEY_SIMULATOR_STATE", "FIADO_SIMULATED_CLOCK"):
        value = os.environ.get(variable)
        if value and not Path(value).is_absolute():
            os.environ[variable] = str(REPO_ROOT / value)


def require_local() -> None:
    """Falla si el proceso no está marcado como local o corre dentro de Lambda."""
    if os.environ.get("FIADO_ENV") != LOCAL:
        raise NotLocalEnvironment(
            "Las herramientas de desarrollo exigen FIADO_ENV=local. "
            f"Valor actual: {os.environ.get('FIADO_ENV')!r}"
        )
    if os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        raise NotLocalEnvironment("Las herramientas de desarrollo no corren dentro de Lambda")
    endpoint = os.environ.get("AWS_ENDPOINT_URL_DYNAMODB", "")
    if not endpoint.startswith(("http://localhost", "http://127.0.0.1")):
        raise NotLocalEnvironment(
            "En local DynamoDB debe apuntar a DynamoDB Local "
            "(AWS_ENDPOINT_URL_DYNAMODB=http://localhost:8000)"
        )
