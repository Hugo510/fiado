"""El caso de uso con la librería real de Standard Webhooks y un inbox en memoria."""

import time

import pytest

from fiado.application.ports import PaymentSource
from fiado.application.receive_pey_webhook import ReceivePeyWebhook, WebhookStatus
from fiado.infrastructure.secrets import SecretNotConfigured
from fiado.infrastructure.webhook_verifier import StandardWebhooksVerifier
from tests.fakes import (
    BANK_EVENT,
    DEFAULT_STORE,
    LINK_EVENT,
    PUSH_EVENT,
    QR_EVENT,
    InMemoryPaymentInbox,
    fixture,
    signed_request,
    webhook_use_case,
)


@pytest.fixture
def inbox() -> InMemoryPaymentInbox:
    return InMemoryPaymentInbox()


@pytest.fixture
def use_case(inbox: InMemoryPaymentInbox) -> ReceivePeyWebhook:
    return webhook_use_case(inbox)


def _send(use_case: ReceivePeyWebhook, event: object, **kwargs: object):
    body, headers = signed_request(event, **kwargs)
    return use_case.execute(body=body, headers=headers)


# --- Los cuatro eventos -------------------------------------------------------


def test_pago_de_qr_se_guarda(use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox) -> None:
    result = _send(use_case, fixture(QR_EVENT))

    assert result.status is WebhookStatus.RECORDED
    assert result.recorded == ("01TXQRFICTICIA000000000001",)
    assert inbox.amounts() == {"01TXQRFICTICIA000000000001": 15050}
    assert ("tienda-demo", "01TXQRFICTICIA000000000001") in inbox.payments
    assert inbox.sources["01TXQRFICTICIA000000000001"] is PaymentSource.WEBHOOK


def test_pago_de_solicitud_al_celular_se_guarda(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    assert _send(use_case, fixture(PUSH_EVENT)).status is WebhookStatus.RECORDED
    assert inbox.amounts() == {"01TXPNFICTICIA000000000001": 10000}


def test_link_de_pago_guarda_cada_transaccion(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    result = _send(use_case, fixture(LINK_EVENT))

    assert result.status is WebhookStatus.RECORDED
    assert inbox.amounts() == {
        "01TXLINKFICTICIA0000000001": 6000,
        "01TXLINKFICTICIA0000000002": 4000,
    }


def test_link_parcial_y_luego_pagado_no_duplica_la_primera_transaccion(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    full = fixture(LINK_EVENT)
    partial = fixture(LINK_EVENT, status="PARTIAL", transactions=full["transactions"][:1])

    _send(use_case, partial, webhook_id="msg_ficticio_0001")
    result = _send(use_case, full, webhook_id="msg_ficticio_0002")

    assert result.status is WebhookStatus.RECORDED
    assert result.recorded == ("01TXLINKFICTICIA0000000002",)
    assert result.duplicates == ("01TXLINKFICTICIA0000000001",)
    assert len(inbox.payments) == 2


@pytest.mark.parametrize(
    "event",
    [
        fixture(BANK_EVENT),
        {"type": "evento.futuro", "dato": 1},
        fixture(LINK_EVENT, transactions=[]),
    ],
)
def test_eventos_sin_pagos_responden_ok_y_solo_registran_la_entrega(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox, event: dict
) -> None:
    result = _send(use_case, event)

    assert result.status is WebhookStatus.IGNORED
    assert inbox.deliveries == {"msg_ficticio_0001": event["type"]}
    assert inbox.payments == {}


# --- Idempotencia ---------------------------------------------------------------


def test_webhook_duplicado_con_el_mismo_webhook_id_no_tiene_efecto(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    first = _send(use_case, fixture(QR_EVENT))
    second = _send(use_case, fixture(QR_EVENT))

    assert first.status is WebhookStatus.RECORDED
    assert second.status is WebhookStatus.DUPLICATE
    assert len(inbox.payments) == 1
    assert len(inbox.deliveries) == 1


def test_mismo_transaction_id_en_otra_entrega_no_tiene_efecto(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    _send(use_case, fixture(QR_EVENT), webhook_id="msg_ficticio_0001")
    result = _send(use_case, fixture(QR_EVENT, amount=999), webhook_id="msg_ficticio_0002")

    assert result.status is WebhookStatus.DUPLICATE
    assert inbox.amounts() == {"01TXQRFICTICIA000000000001": 15050}
    assert set(inbox.deliveries) == {"msg_ficticio_0001", "msg_ficticio_0002"}


def test_segundo_pago_del_mismo_qr_se_guarda_como_otro_pago(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    """Un QR puede pagarse más de una vez: cada pago trae su transactionId.

    Aquí ambos quedan guardados. Abrir la excepción "segundo pago" necesita el
    cobro, que llega con el dominio del hito 2.
    """
    _send(use_case, fixture(QR_EVENT), webhook_id="msg_ficticio_0001")
    result = _send(
        use_case,
        fixture(QR_EVENT, transactionId="01TXQRFICTICIA000000000002"),
        webhook_id="msg_ficticio_0002",
    )

    assert result.status is WebhookStatus.RECORDED
    assert len(inbox.payments) == 2
    assert {s.payment.pey_reference for s in inbox.payments.values()} == {"IDCFICTICIO0001"}


def test_monto_distinto_al_esperado_se_guarda_tal_como_llego(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    """El pago conserva el monto recibido, sea cual sea el del cobro.

    Compararlo con el monto esperado y abrir la excepción es del hito 2.
    """
    result = _send(use_case, fixture(QR_EVENT, amount=149.5))

    assert result.status is WebhookStatus.RECORDED
    assert inbox.amounts() == {"01TXQRFICTICIA000000000001": 14950}


def test_pago_sin_external_metadata_usa_el_negocio_configurado(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    _send(use_case, fixture(QR_EVENT, metadata={}))

    assert (DEFAULT_STORE, "01TXQRFICTICIA000000000001") in inbox.payments


# --- Firma ----------------------------------------------------------------------


def test_firma_invalida_se_rechaza_sin_guardar(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    result = _send(use_case, fixture(QR_EVENT), secret="whsec_b3Ryby1zZWNyZXRvLWZpY3RpY2lv")

    assert result.status is WebhookStatus.INVALID_SIGNATURE
    assert inbox.deliveries == {}
    assert inbox.payments == {}


def test_cuerpo_alterado_se_rechaza(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    body, headers = signed_request(fixture(QR_EVENT))

    result = use_case.execute(body=body.replace(b"150.5", b"1.5"), headers=headers)

    assert result.status is WebhookStatus.INVALID_SIGNATURE
    assert inbox.payments == {}


def test_encabezados_faltantes_se_rechazan(use_case: ReceivePeyWebhook) -> None:
    body, headers = signed_request(fixture(QR_EVENT))
    del headers["webhook-signature"]

    assert use_case.execute(body=body, headers=headers).status is WebhookStatus.INVALID_SIGNATURE


def test_marca_de_tiempo_vieja_se_rechaza(use_case: ReceivePeyWebhook) -> None:
    result = _send(use_case, fixture(QR_EVENT), timestamp=int(time.time()) - 3600)

    assert result.status is WebhookStatus.INVALID_SIGNATURE


def test_encabezados_con_mayusculas_se_aceptan(use_case: ReceivePeyWebhook) -> None:
    body, headers = signed_request(fixture(QR_EVENT))
    headers = {name.title(): value for name, value in headers.items()}

    assert use_case.execute(body=body, headers=headers).status is WebhookStatus.RECORDED


@pytest.mark.parametrize(
    "event",
    ["no es json", "[1, 2]", {"sin": "tipo"}, fixture(QR_EVENT, transactionId=None)],
)
def test_contenido_firmado_pero_ilegible_no_guarda_nada(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox, event: object
) -> None:
    result = _send(use_case, event)

    assert result.status is WebhookStatus.MALFORMED
    assert inbox.deliveries == {}
    assert inbox.payments == {}


def test_secreto_sin_base64_se_usa_como_bytes_crudos() -> None:
    raw_secret = "secreto ficticio: no es base64!"
    body, headers = signed_request(fixture(QR_EVENT), secret=raw_secret.encode())

    StandardWebhooksVerifier(lambda: raw_secret).verify(body, headers)


def test_secreto_vacio_no_verifica_nada() -> None:
    body, headers = signed_request(fixture(QR_EVENT))

    with pytest.raises(SecretNotConfigured):
        StandardWebhooksVerifier(lambda: "  ").verify(body, headers)
