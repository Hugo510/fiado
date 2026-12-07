"""El caso de uso con la librería real de Standard Webhooks y un inbox en memoria."""

import base64
import time

import pytest

from fiado.application.ports import ExceptionReason, InvalidSignature, PaymentSource
from fiado.application.receive_pey_webhook import ReceivePeyWebhook, WebhookStatus
from fiado.infrastructure.secrets import SecretNotConfigured
from fiado.infrastructure.webhook_verifier import (
    DEFAULT_SECRET_FORMAT,
    SecretFormat,
    StandardWebhooksVerifier,
    WebhookSecretMisconfigured,
    parse_secret_format,
)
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
    assert (DEFAULT_STORE, "01TXQRFICTICIA000000000001") in inbox.payments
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
    ("event", "event_type"),
    [
        ("no es json", "unknown"),
        ("[1, 2]", "unknown"),
        ({"sin": "tipo"}, "unknown"),
        (fixture(QR_EVENT, transactionId=None), "codi.qr.payment_received"),
    ],
)
def test_contenido_firmado_pero_ilegible_guarda_la_entrega_y_abre_excepcion(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox, event: object, event_type: str
) -> None:
    result = _send(use_case, event)
    repeated = _send(use_case, event)

    assert result.status is WebhookStatus.MALFORMED
    assert repeated.status is WebhookStatus.DUPLICATE
    assert inbox.deliveries == {"msg_ficticio_0001": event_type}
    assert inbox.payments == {}
    [(store_id, subject, note)] = inbox.exceptions
    assert (store_id, subject) == (DEFAULT_STORE, "WH#msg_ficticio_0001")
    assert note.reason is ExceptionReason.MALFORMED_EVENT
    assert note.detail == result.detail


# --- Llave del pago: siempre el negocio de la instalación -------------------------


def test_store_id_ajeno_en_la_metadata_no_cambia_la_llave_y_abre_excepcion(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    foreign = {"externalMetadata": {"storeId": "otra-tienda", "chargeId": "cobro-demo-qr"}}

    result = _send(use_case, fixture(QR_EVENT, metadata=foreign))

    assert result.status is WebhookStatus.RECORDED
    assert list(inbox.payments) == [(DEFAULT_STORE, "01TXQRFICTICIA000000000001")]
    [(store_id, subject, note)] = inbox.exceptions
    assert (store_id, subject) == (DEFAULT_STORE, "01TXQRFICTICIA000000000001")
    assert note.reason is ExceptionReason.STORE_MISMATCH
    assert "otra-tienda" in note.detail


def test_store_id_propio_o_ausente_no_es_excepcion_de_negocio_ajeno(
    use_case: ReceivePeyWebhook, inbox: InMemoryPaymentInbox
) -> None:
    _send(use_case, fixture(QR_EVENT))
    _send(use_case, fixture(PUSH_EVENT, metadata={}), webhook_id="msg_ficticio_0002")

    assert len(inbox.payments) == 2
    # No hay cobros en esta prueba: la única excepción es "pago sin cobro vigente".
    assert inbox.reasons() == ["NO_ACTIVE_CHARGE", "NO_ACTIVE_CHARGE"]


# --- Formato del secreto ----------------------------------------------------------

RAW_KEY = b"secreto-ficticio-de-pruebas-0002"
BASE64_SECRET = base64.b64encode(RAW_KEY).decode()  # sin prefijo whsec_
TEXT_SECRET = "secreto ficticio: no es base64!"


def _verify(secret: str, secret_format: SecretFormat, signing_key: str | bytes) -> None:
    body, headers = signed_request(fixture(QR_EVENT), secret=signing_key)
    StandardWebhooksVerifier(lambda: secret, secret_format).verify(body, headers)


def test_el_formato_por_defecto_es_base64() -> None:
    assert DEFAULT_SECRET_FORMAT is SecretFormat.BASE64
    assert parse_secret_format(None) is SecretFormat.BASE64
    assert parse_secret_format("  ") is SecretFormat.BASE64
    assert parse_secret_format(" TEXT ") is SecretFormat.TEXT


def test_formato_desconocido_es_un_error_de_configuracion() -> None:
    with pytest.raises(WebhookSecretMisconfigured, match="PEY_WEBHOOK_SECRET_FORMAT"):
        parse_secret_format("hex")


def test_secreto_sin_prefijo_en_base64_se_decodifica() -> None:
    _verify(BASE64_SECRET, SecretFormat.BASE64, RAW_KEY)


def test_secreto_sin_prefijo_como_texto_se_usa_tal_cual() -> None:
    _verify(TEXT_SECRET, SecretFormat.TEXT, TEXT_SECRET.encode())


def test_el_formato_no_se_adivina_por_el_contenido() -> None:
    """Un secreto que parece base64 se lee como texto si así está configurado."""
    _verify(BASE64_SECRET, SecretFormat.TEXT, BASE64_SECRET.encode())
    with pytest.raises(InvalidSignature):
        _verify(BASE64_SECRET, SecretFormat.TEXT, RAW_KEY)
    with pytest.raises(InvalidSignature):
        _verify(BASE64_SECRET, SecretFormat.BASE64, BASE64_SECRET.encode())


@pytest.mark.parametrize("secret_format", list(SecretFormat))
def test_con_prefijo_whsec_el_formato_configurado_no_importa(secret_format: SecretFormat) -> None:
    _verify(f"whsec_{BASE64_SECRET}", secret_format, RAW_KEY)


def test_secreto_que_no_es_base64_con_formato_base64_es_error_de_configuracion() -> None:
    with pytest.raises(WebhookSecretMisconfigured) as error:
        _verify(TEXT_SECRET, SecretFormat.BASE64, TEXT_SECRET.encode())

    assert "PEY_WEBHOOK_SECRET_FORMAT=text" in str(error.value)
    assert TEXT_SECRET not in str(error.value)


def test_el_motivo_de_firma_invalida_dice_como_se_leyo_el_secreto_sin_mostrarlo() -> None:
    with pytest.raises(InvalidSignature) as error:
        _verify(BASE64_SECRET, SecretFormat.BASE64, b"otra-llave-ficticia-de-pruebas-01")

    assert "secreto leído como base64" in str(error.value)
    assert BASE64_SECRET not in str(error.value)


def test_secreto_vacio_no_verifica_nada() -> None:
    body, headers = signed_request(fixture(QR_EVENT))

    with pytest.raises(SecretNotConfigured):
        StandardWebhooksVerifier(lambda: "  ").verify(body, headers)
