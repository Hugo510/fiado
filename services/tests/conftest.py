"""Configuración común de las pruebas. Todo corre con datos ficticios."""

import importlib
import os
import socket
import sys
import uuid
from collections.abc import Iterator
from urllib.parse import urlsplit

import pytest

from tests.fakes import FAKE_WEBHOOK_SECRET

DYNAMODB_LOCAL = os.environ.get("FIADO_TEST_DYNAMODB_ENDPOINT", "http://localhost:8000")


def _reachable(url: str) -> bool:
    parts = urlsplit(url)
    try:
        with socket.create_connection((parts.hostname, parts.port or 80), timeout=0.5):
            return True
    except OSError:
        return False


class _CurrentStdout:
    """Escribe en la salida estándar del momento, no en la que había al importar."""

    def write(self, text: str) -> int:
        return sys.stdout.write(text)

    def flush(self) -> None:
        sys.stdout.flush()


@pytest.fixture(scope="session", autouse=True)
def _logs_to_current_stdout() -> None:
    """Los registros de las Lambdas salen por la salida que la prueba captura, sin
    depender de qué prueba importó primero cada módulo."""
    for name in ("api", "public", "webhook", "payday"):
        module = importlib.import_module(f"fiado.entrypoints.{name}")
        for handler in module.logger.handlers:
            handler.setStream(_CurrentStdout())


@pytest.fixture
def local_env(monkeypatch: pytest.MonkeyPatch, tmp_path) -> dict[str, str]:
    """Entorno local completo, con simulador y una tabla propia de la prueba."""
    values = {
        "FIADO_ENV": "local",
        "FIADO_PAYMENTS_MODE": "simulator",
        "STORE_ID": "tienda-demo",
        "TABLE_NAME": f"fiado-test-{uuid.uuid4().hex[:12]}",
        "AWS_ENDPOINT_URL_DYNAMODB": DYNAMODB_LOCAL,
        "AWS_DEFAULT_REGION": "us-east-1",
        "AWS_ACCESS_KEY_ID": "local",
        "AWS_SECRET_ACCESS_KEY": "local",
        "PEY_WEBHOOK_SECRET": FAKE_WEBHOOK_SECRET,
        "LINK_SIGNING_KEY": "llave-ficticia-de-enlaces-para-las-pruebas-0001",
        "PEY_SIMULATOR_STATE": str(tmp_path / "pey-simulator.json"),
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)

    from fiado.entrypoints import bootstrap

    bootstrap.reset()
    yield values
    bootstrap.reset()


@pytest.fixture
def dynamodb_table(local_env: dict[str, str]) -> Iterator[tuple[object, str]]:
    """Tabla real en DynamoDB Local, creada con el mismo script que usa el entorno local."""
    if not _reachable(DYNAMODB_LOCAL):
        if os.environ.get("FIADO_REQUIRE_DYNAMODB"):
            pytest.fail(f"DynamoDB Local no responde en {DYNAMODB_LOCAL}")
        pytest.skip(f"DynamoDB Local no responde en {DYNAMODB_LOCAL} (docker compose up -d)")
    import boto3

    from fiado_local.table import ensure_table

    client = boto3.client("dynamodb")
    ensure_table(client, local_env["TABLE_NAME"])
    yield client, local_env["TABLE_NAME"]
    # El invariante de saldos se comprueba al terminar cada prueba que usa la tabla.
    from fiado_local.invariant import violations

    problems = violations(client, local_env["TABLE_NAME"], local_env["STORE_ID"])
    client.delete_table(TableName=local_env["TABLE_NAME"])
    assert problems == [], "Los saldos no cuadran:\n- " + "\n- ".join(problems)


@pytest.fixture
def world(tmp_path):
    """El negocio en memoria de las pruebas de flujo, con su simulador y su reloj."""
    from tests.test_fiado_flow import World

    world = World(tmp_path)
    yield world
    # El invariante de saldos se comprueba al terminar cada caso.
    assert world.ledger.violations() == []
