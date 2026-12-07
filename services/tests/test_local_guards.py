"""Los adaptadores de desarrollo no pueden activarse fuera de local."""

import pytest

from fiado.entrypoints import bootstrap
from fiado.infrastructure.env_secrets import EnvSecret
from fiado.infrastructure.secrets import SecretNotConfigured
from fiado_local.env import NotLocalEnvironment, parse_env, require_local
from fiado_local.identity import DevIdentity
from fiado_local.server import create_server


def test_identidad_de_desarrollo_reconoce_a_los_dos_usuarios(local_env) -> None:
    identity = DevIdentity()

    owner = identity.authenticate("Bearer dev-owner")
    employee = identity.authenticate("bearer dev-employee")

    assert owner is not None and owner.claims()["cognito:groups"] == "[owner]"
    assert employee is not None and employee.claims()["cognito:groups"] == "[employee]"
    assert owner.email.endswith("@fiado.example")


@pytest.mark.parametrize("header", [None, "", "dev-owner", "Bearer otro", "Basic dev-owner"])
def test_identidad_de_desarrollo_rechaza_lo_demas(local_env, header) -> None:
    assert DevIdentity().authenticate(header) is None


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("FIADO_ENV", "production"),
        ("FIADO_ENV", ""),
        ("AWS_LAMBDA_FUNCTION_NAME", "FiadoApi-Funcion"),
        ("AWS_ENDPOINT_URL_DYNAMODB", "https://dynamodb.us-east-1.amazonaws.com"),
    ],
)
def test_identidad_y_servidor_fallan_al_arrancar_fuera_de_local(
    local_env, monkeypatch, variable: str, value: str
) -> None:
    monkeypatch.setenv(variable, value)

    with pytest.raises(NotLocalEnvironment):
        require_local()
    with pytest.raises(NotLocalEnvironment):
        DevIdentity()
    with pytest.raises(NotLocalEnvironment):
        create_server(port=0)


def test_sin_fiado_env_no_hay_identidad_de_desarrollo(local_env, monkeypatch) -> None:
    monkeypatch.delenv("FIADO_ENV")

    with pytest.raises(NotLocalEnvironment):
        DevIdentity()


@pytest.mark.parametrize("mode", ["simulator", "pey"])
def test_los_modos_locales_de_pago_no_arrancan_dentro_de_lambda(
    local_env, monkeypatch, mode: str
) -> None:
    monkeypatch.setenv("FIADO_PAYMENTS_MODE", mode)
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "FiadoApi-Funcion")

    with pytest.raises(bootstrap.UnsafeConfiguration):
        bootstrap.payments_mode()
    with pytest.raises(bootstrap.UnsafeConfiguration):
        bootstrap.receive_pey_webhook()


def test_sin_configurar_el_modo_es_aws(local_env, monkeypatch) -> None:
    monkeypatch.delenv("FIADO_PAYMENTS_MODE")
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "FiadoApi-Funcion")

    assert bootstrap.payments_mode() is bootstrap.PaymentsMode.AWS


def test_modo_desconocido_es_un_error(local_env, monkeypatch) -> None:
    monkeypatch.setenv("FIADO_PAYMENTS_MODE", "produccion")

    with pytest.raises(bootstrap.UnsafeConfiguration):
        bootstrap.payments_mode()


def test_cada_modo_elige_su_pasarela_y_su_fuente_de_secretos(local_env, monkeypatch) -> None:
    from fiado.infrastructure.pey_client import PeyClient
    from fiado.infrastructure.pey_simulator import SimulatedPeyGateway
    from fiado.infrastructure.secrets import SecretsManagerSecret

    assert isinstance(bootstrap.pey_gateway(), SimulatedPeyGateway)
    assert isinstance(bootstrap.webhook_secret(), EnvSecret)
    assert bootstrap.bank_account_id()() is None

    bootstrap.reset()
    monkeypatch.setenv("FIADO_PAYMENTS_MODE", "pey")
    # La pasarela real va envuelta en la que mide latencia y errores.
    assert isinstance(bootstrap.pey_gateway()._inner, PeyClient)
    assert isinstance(bootstrap.webhook_secret(), EnvSecret)

    bootstrap.reset()
    monkeypatch.setenv("FIADO_PAYMENTS_MODE", "aws")
    monkeypatch.setenv("WEBHOOK_SECRET_ID", "arn:aws:secretsmanager:ficticio")
    monkeypatch.setenv("PEY_API_KEY_SECRET_ID", "arn:aws:secretsmanager:ficticio")
    assert isinstance(bootstrap.pey_gateway()._inner, PeyClient)
    assert isinstance(bootstrap.webhook_secret(), SecretsManagerSecret)


def test_secreto_de_entorno_vacio_o_pendiente_no_esta_configurado(monkeypatch) -> None:
    monkeypatch.setenv("SECRETO_FICTICIO", "valor-ficticio")
    assert EnvSecret("SECRETO_FICTICIO")() == "valor-ficticio"

    for value in ("", "  ", "PENDIENTE"):
        monkeypatch.setenv("SECRETO_FICTICIO", value)
        with pytest.raises(SecretNotConfigured):
            EnvSecret("SECRETO_FICTICIO")()


def test_lee_el_formato_de_env_local() -> None:
    text = "# comentario\nA=1\n\nB = \"dos palabras\"\nC='x=y'\nsin_igual\nD=\n"

    assert parse_env(text) == {"A": "1", "B": "dos palabras", "C": "x=y", "D": ""}


def test_env_example_solo_tiene_valores_ficticios() -> None:
    from fiado_local.env import REPO_ROOT

    values = parse_env((REPO_ROOT / ".env.example").read_text(encoding="utf-8"))

    assert values["FIADO_ENV"] == "local"
    assert values["FIADO_PAYMENTS_MODE"] == "simulator"
    assert values["PEY_API_KEY"] == "" and values["PEY_BANK_ACCOUNT_ID"] == ""
    assert values["AWS_ACCESS_KEY_ID"] == values["AWS_SECRET_ACCESS_KEY"] == "local"
    assert values["AWS_ENDPOINT_URL_DYNAMODB"].startswith("http://localhost")


def test_env_local_manda_sobre_credenciales_reales_de_la_terminal(monkeypatch, tmp_path) -> None:
    from fiado_local.env import load_env

    env_file = tmp_path / ".env.local"
    env_file.write_text("AWS_ACCESS_KEY_ID=local\nFIADO_ENV=local\n", encoding="utf-8")
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "llave-ficticia-de-la-terminal")
    monkeypatch.setenv("AWS_SESSION_TOKEN", "token-ficticio")
    monkeypatch.setenv("AWS_PROFILE", "perfil-ficticio")

    load_env(env_file)

    import os

    assert os.environ["AWS_ACCESS_KEY_ID"] == "local"
    assert "AWS_SESSION_TOKEN" not in os.environ
    assert "AWS_PROFILE" not in os.environ


def test_el_reloj_simulado_se_niega_dentro_de_lambda(local_env, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv(bootstrap.SIMULATED_CLOCK_VARIABLE, str(tmp_path / "reloj.json"))
    bootstrap.reset()
    clock = bootstrap.simulated_clock()
    assert clock is not None
    clock.set_to(1_800_000_000)
    assert abs(bootstrap._clock() - 1_800_000_000) <= 2
    clock.reset()
    assert clock.offset_seconds() == 0

    bootstrap.reset()
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "FiadoPayday-Funcion")
    with pytest.raises(bootstrap.UnsafeConfiguration):
        bootstrap.simulated_clock()
    with pytest.raises(bootstrap.UnsafeConfiguration):
        bootstrap._clock()


def test_sin_la_variable_el_reloj_es_el_del_sistema(local_env, monkeypatch) -> None:
    import time

    monkeypatch.delenv(bootstrap.SIMULATED_CLOCK_VARIABLE, raising=False)
    bootstrap.reset()

    assert bootstrap.simulated_clock() is None
    assert abs(bootstrap._clock() - int(time.time())) <= 2
