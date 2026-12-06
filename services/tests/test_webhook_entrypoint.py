import base64
import json

import pytest

from fiado.entrypoints.webhook import MAX_BODY_BYTES, handle
from fiado.infrastructure.secrets import PLACEHOLDER, SecretNotConfigured
from tests.fakes import (
    BANK_EVENT,
    FAKE_WEBHOOK_SECRET,
    QR_EVENT,
    InMemoryPaymentInbox,
    fixture,
    signed_request,
    webhook_use_case,
)


def _secret_not_loaded() -> str:
    raise SecretNotConfigured(PLACEHOLDER)


def _factory(inbox: InMemoryPaymentInbox, **kwargs: object):
    use_case = webhook_use_case(inbox, **kwargs)
    return lambda: use_case


def _event(body: bytes, headers: dict[str, str], *, encoded: bool = False) -> dict:
    """Evento de API Gateway HTTP API, formato 2.0."""
    return {
        "version": "2.0",
        "routeKey": "POST /webhooks/pey",
        "headers": headers,
        "body": base64.b64encode(body).decode() if encoded else body.decode(),
        "isBase64Encoded": encoded,
    }


@pytest.mark.parametrize("encoded", [False, True])
def test_pago_valido_responde_200(encoded: bool) -> None:
    inbox = InMemoryPaymentInbox()
    body, headers = signed_request(fixture(QR_EVENT))

    response = handle(_event(body, headers, encoded=encoded), _factory(inbox))

    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "RECORDED"}
    assert len(inbox.payments) == 1


def test_entrega_repetida_responde_200_sin_duplicar() -> None:
    inbox = InMemoryPaymentInbox()
    event = _event(*signed_request(fixture(QR_EVENT)))

    handle(event, _factory(inbox))
    response = handle(event, _factory(inbox))

    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "DUPLICATE"}
    assert len(inbox.payments) == 1


@pytest.mark.parametrize("event", [fixture(BANK_EVENT), {"type": "evento.futuro"}])
def test_evento_sin_pagos_responde_200(event: dict) -> None:
    response = handle(_event(*signed_request(event)), _factory(InMemoryPaymentInbox()))

    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "IGNORED"}


def test_firma_invalida_responde_401() -> None:
    inbox = InMemoryPaymentInbox()
    body, headers = signed_request(fixture(QR_EVENT))
    headers["webhook-signature"] = "v1,ZmlybWEtZmFsc2E="

    response = handle(_event(body, headers), _factory(inbox))

    assert response["statusCode"] == 401
    assert inbox.deliveries == {}


def test_sin_encabezados_responde_401() -> None:
    assert handle({"body": "{}"}, _factory(InMemoryPaymentInbox()))["statusCode"] == 401


def test_contenido_firmado_ilegible_responde_200_y_queda_como_excepcion(caplog) -> None:
    inbox = InMemoryPaymentInbox()
    event = _event(*signed_request(fixture(QR_EVENT, amount="x")))

    with caplog.at_level("WARNING"):
        response = handle(event, _factory(inbox))

    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "MALFORMED"}
    assert list(inbox.deliveries) == ["msg_ficticio_0001"]
    assert [note.reason.value for _, _, note in inbox.exceptions] == ["MALFORMED_EVENT"]
    [record] = [r for r in caplog.records if r.getMessage() == "pey_webhook"]
    assert record.levelname == "WARNING"


def test_firma_invalida_deja_un_registro_claro_sin_el_secreto(caplog) -> None:
    body, headers = signed_request(fixture(QR_EVENT), secret=b"otra-llave-ficticia-de-pruebas-01")

    with caplog.at_level("WARNING"):
        response = handle(_event(body, headers), _factory(InMemoryPaymentInbox()))

    assert response["statusCode"] == 401
    [record] = [r for r in caplog.records if r.getMessage() == "pey_webhook_invalid_signature"]
    assert record.webhook_id == "msg_ficticio_0001"
    assert "secreto leído como whsec_" in record.detail
    assert "PEY_WEBHOOK_SECRET_FORMAT" in record.hint
    logged = repr(vars(record))
    assert FAKE_WEBHOOK_SECRET not in logged
    assert FAKE_WEBHOOK_SECRET.removeprefix("whsec_") not in logged


def test_formato_de_secreto_mal_configurado_responde_503_y_lo_explica(caplog) -> None:
    text_secret = "secreto ficticio: no es base64!"
    event = _event(*signed_request(fixture(QR_EVENT), secret=text_secret.encode()))

    with caplog.at_level("ERROR"):
        response = handle(event, _factory(InMemoryPaymentInbox(), secret=lambda: text_secret))

    assert response["statusCode"] == 503
    [record] = [r for r in caplog.records if r.getMessage() == "webhook_secret_not_configured"]
    assert "PEY_WEBHOOK_SECRET_FORMAT=text" in record.detail
    assert text_secret not in repr(vars(record))


def test_cuerpo_demasiado_grande_responde_413_sin_verificar() -> None:
    event = {"headers": {}, "body": "x" * (MAX_BODY_BYTES + 1)}

    assert handle(event, _factory(InMemoryPaymentInbox()))["statusCode"] == 413


def test_base64_invalido_responde_400() -> None:
    event = {"headers": {}, "body": "%%%", "isBase64Encoded": True}

    assert handle(event, _factory(InMemoryPaymentInbox()))["statusCode"] == 400


def test_secreto_sin_cargar_responde_503_para_que_pey_reintente() -> None:
    inbox = InMemoryPaymentInbox()
    event = _event(*signed_request(fixture(QR_EVENT)))

    response = handle(event, _factory(inbox, secret=_secret_not_loaded))

    assert response["statusCode"] == 503
    assert inbox.deliveries == {}


def test_los_registros_llevan_identificadores_y_nunca_el_cuerpo(caplog) -> None:
    event = _event(*signed_request(fixture(QR_EVENT)))

    with caplog.at_level("INFO"):
        handle(event, _factory(InMemoryPaymentInbox()))

    [record] = [r for r in caplog.records if r.getMessage() == "pey_webhook"]
    assert record.recorded == ["01TXQRFICTICIA000000000001"]
    assert record.webhook_id == "msg_ficticio_0001"
    logged = repr(vars(record))
    assert "clabe" not in logged and "trackingKey" not in logged and "150.5" not in logged
