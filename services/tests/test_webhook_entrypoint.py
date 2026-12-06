import base64
import json

import pytest

from fiado.entrypoints.webhook import MAX_BODY_BYTES, handle
from fiado.infrastructure.secrets import PLACEHOLDER, SecretNotConfigured
from tests.fakes import (
    BANK_EVENT,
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


def test_contenido_firmado_ilegible_responde_422() -> None:
    event = _event(*signed_request(fixture(QR_EVENT, amount="x")))

    assert handle(event, _factory(InMemoryPaymentInbox()))["statusCode"] == 422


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
