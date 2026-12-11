"""El `bankAccountId` de pey es opcional: sin él, pey usa la cuenta de la API key."""

from functools import cache

import pytest
from aws_lambda_powertools.utilities import parameters

from fiado.entrypoints import bootstrap
from fiado.infrastructure import secrets
from tests.test_pey_client import METADATA, FakeTransport, _client

PARAMETER = "/fiado/tienda-ficticia/pey-bank-account-id"
FAKE_ACCOUNT = "01CUENTAFICTICIA0000000001"
NOT_FOUND = parameters.exceptions.GetParameterError(
    "An error occurred (ParameterNotFound) when calling the GetParameter operation: "
)
ACCESS_DENIED = parameters.exceptions.GetParameterError(
    "An error occurred (AccessDeniedException) when calling the GetParameter operation"
)


@pytest.fixture
def parameter(monkeypatch: pytest.MonkeyPatch):
    """Modo AWS con Parameter Store sustituido: `set(valor o error)` decide qué responde."""
    state: dict[str, object] = {"outcome": NOT_FOUND}

    def get_parameter(name: str, **_: object) -> object:
        assert name == PARAMETER
        outcome = state["outcome"]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setenv("FIADO_PAYMENTS_MODE", "aws")
    monkeypatch.setenv("PEY_BANK_ACCOUNT_SECRET_ID", PARAMETER)
    monkeypatch.setattr(secrets.parameters, "get_parameter", get_parameter)
    bootstrap.reset()
    yield lambda outcome: state.__setitem__("outcome", outcome)
    bootstrap.reset()


def _payloads(bank_account_id: str | None) -> list[dict]:
    """Lo que viaja a pey en un código QR y en una solicitud al celular."""
    transport = FakeTransport(
        (
            201,
            {
                "id": "IDCFICTICIO0001",
                "qrString": "{...}",
                "transactionId": "TXFICTICIA0001",
                "codiId": "CODIFICTICIO0001",
            },
        )
    )
    client = _client(transport)
    common = {
        "amount_cents": 1,
        "concept": "Fiado",
        "expiration_seconds": 360,
        "metadata": METADATA,
        "bank_account_id": bank_account_id,
    }
    client.create_qr(**common)
    client.create_push(phone_number="5555550101", **common)
    return [body for _, _, _, body in transport.calls]


def test_parametro_inexistente_no_manda_bank_account_id(parameter) -> None:
    account = bootstrap.bank_account_id()()

    assert account is None
    for payload in _payloads(account):
        assert "bankAccountId" not in payload


@pytest.mark.parametrize("value", ["PENDIENTE", " PENDIENTE\n", ""])
def test_parametro_con_el_marcador_o_vacio_tampoco_lo_manda(parameter, value: str) -> None:
    parameter(value)

    account = bootstrap.bank_account_id()()

    assert account is None
    for payload in _payloads(account):
        assert "bankAccountId" not in payload


def test_parametro_con_valor_se_manda(parameter) -> None:
    parameter(f"  {FAKE_ACCOUNT}\n")

    account = bootstrap.bank_account_id()()

    assert account == FAKE_ACCOUNT
    for payload in _payloads(account):
        assert payload["bankAccountId"] == FAKE_ACCOUNT


def test_un_error_de_permisos_falla_y_no_se_toma_por_cuenta_vinculada(parameter) -> None:
    parameter(ACCESS_DENIED)

    with pytest.raises(parameters.exceptions.GetParameterError):
        bootstrap.bank_account_id()()


def test_pey_ops_crea_el_codigo_sin_bank_account_id(parameter, monkeypatch) -> None:
    from fiado.entrypoints import pey_ops

    transport = FakeTransport((201, {"id": "IDCFICTICIO0001", "qrString": "{...}"}))
    monkeypatch.setenv("STORE_ID", "tienda-ficticia")
    monkeypatch.setattr(bootstrap, "pey_gateway", cache(lambda: _client(transport)))

    pey_ops._create_qr({"amountCents": 1, "generateImage": False})

    assert "bankAccountId" not in transport.calls[0][3]


def test_registra_una_vez_por_arranque_que_cuenta_usa_sin_el_id(parameter, caplog) -> None:
    account = bootstrap.bank_account_id()
    with caplog.at_level("INFO"):
        account()
        account()
        parameter(FAKE_ACCOUNT)
        account()
        account()

    records = [r for r in caplog.records if r.getMessage() == "pey_bank_account"]
    assert [r.bank_account for r in records] == [
        bootstrap.LINKED_BANK_ACCOUNT,
        bootstrap.CONFIGURED_BANK_ACCOUNT,
    ]
    assert FAKE_ACCOUNT not in caplog.text


def test_en_local_con_pey_real_la_variable_vacia_tampoco_lo_manda(monkeypatch) -> None:
    monkeypatch.setenv("FIADO_ENV", "local")
    monkeypatch.setenv("FIADO_PAYMENTS_MODE", "pey")
    monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)
    monkeypatch.setenv("PEY_BANK_ACCOUNT_ID", "")
    bootstrap.reset()
    try:
        assert bootstrap.bank_account_id()() is None
        monkeypatch.setenv("PEY_BANK_ACCOUNT_ID", FAKE_ACCOUNT)
        assert bootstrap.bank_account_id()() == FAKE_ACCOUNT
    finally:
        bootstrap.reset()
