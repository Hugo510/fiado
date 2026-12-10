import pytest
from aws_lambda_powertools.utilities import parameters

from fiado.infrastructure import secrets
from fiado.infrastructure.secrets import ParameterStoreSecret, SecretNotConfigured

NAME = "/fiado/tienda-ficticia/pey-api-key"


def _reads(monkeypatch, outcome):
    calls = []

    def get_parameter(name, **options):
        calls.append((name, options))
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(secrets.parameters, "get_parameter", get_parameter)
    return calls


def test_lee_el_parametro_descifrado_y_con_cache(monkeypatch) -> None:
    calls = _reads(monkeypatch, "  valor-ficticio\n")
    assert ParameterStoreSecret(NAME, max_age_seconds=60)() == "valor-ficticio"
    assert calls == [(NAME, {"decrypt": True, "max_age": 60})]


@pytest.mark.parametrize("value", ["PENDIENTE", " PENDIENTE ", "", None])
def test_marcador_o_vacio_no_esta_configurado(monkeypatch, value) -> None:
    _reads(monkeypatch, value)
    with pytest.raises(SecretNotConfigured):
        ParameterStoreSecret(NAME)()


def test_un_parametro_que_no_existe_no_esta_configurado(monkeypatch) -> None:
    _reads(
        monkeypatch,
        parameters.exceptions.GetParameterError(
            "An error occurred (ParameterNotFound) when calling the GetParameter operation: "
        ),
    )
    with pytest.raises(SecretNotConfigured):
        ParameterStoreSecret(NAME)()


def test_otra_falla_al_leer_no_se_disfraza_de_secreto_pendiente(monkeypatch) -> None:
    error = parameters.exceptions.GetParameterError(
        "An error occurred (AccessDeniedException) when calling the GetParameter operation"
    )
    _reads(monkeypatch, error)
    with pytest.raises(parameters.exceptions.GetParameterError):
        ParameterStoreSecret(NAME)()
