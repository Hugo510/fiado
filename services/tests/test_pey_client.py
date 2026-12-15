import json
import logging
from collections.abc import Mapping

import pytest

from fiado.application.ports import ChargeMetadata, PeyGateway
from fiado.infrastructure.pey_client import MAX_ATTEMPTS, HttpResponse, PeyClient, PeyError

FAKE_API_KEY = "llave-ficticia-de-pruebas"
METADATA = ChargeMetadata(store_id="tienda-demo", charge_id="cobro-demo-1")
RATE_LIMIT = (
    429,
    {"error": {"message": "Límite", "type": "CALL_LIMIT_REACHED", "requestId": "req-ficticio-1"}},
)


class FakeTransport:
    """Responde en orden con las respuestas dadas; repite la última."""

    def __init__(self, *responses: tuple[int, object]) -> None:
        self._responses = [HttpResponse(s, json.dumps(p).encode()) for s, p in responses]
        self.calls: list[tuple[str, str, dict[str, str], dict | None]] = []

    def request(
        self, method: str, url: str, *, headers: Mapping[str, str], body: bytes | None
    ) -> HttpResponse:
        self.calls.append((method, url, dict(headers), json.loads(body) if body else None))
        return self._responses[min(len(self.calls), len(self._responses)) - 1]


def _client(transport: FakeTransport, sleeps: list[float] | None = None) -> PeyGateway:
    pauses = sleeps if sleeps is not None else []
    return PeyClient(api_key=lambda: FAKE_API_KEY, transport=transport, sleep=pauses.append)


def _create_qr(client: PeyGateway, **overrides: object):
    arguments = {
        "amount_cents": 15050,
        "concept": "Fiado",
        "expiration_seconds": 360,
        "metadata": METADATA,
    }
    return client.create_qr(**{**arguments, **overrides})


def test_crea_qr_en_pesos_con_vigencia_y_metadata() -> None:
    transport = FakeTransport((201, {"id": "IDCFICTICIO0001", "qrString": "{...}"}))

    qr = _create_qr(_client(transport))

    method, url, headers, body = transport.calls[0]
    assert (method, url) == ("POST", "https://api.pey.mx/codi/qr")
    assert headers["authorization"] == f"Bearer {FAKE_API_KEY}"
    assert body == {
        "amount": 150.5,
        "concept": "Fiado",
        "expiration": 360,
        "generateImage": False,
        "metadata": {"storeId": "tienda-demo", "chargeId": "cobro-demo-1"},
    }
    assert (qr.id, qr.qr_string, qr.qr_image) == ("IDCFICTICIO0001", "{...}", None)


def test_un_centavo_viaja_como_un_centesimo_de_peso() -> None:
    transport = FakeTransport((201, {"id": "IDCFICTICIO0002", "qrString": "{...}"}))

    _create_qr(_client(transport), amount_cents=1, bank_account_id="01CUENTAFICTICIA0000000001")

    assert transport.calls[0][3]["amount"] == 0.01
    assert transport.calls[0][3]["bankAccountId"] == "01CUENTAFICTICIA0000000001"


def test_crea_solicitud_al_celular() -> None:
    transport = FakeTransport((200, {"transactionId": "01TXFICTICIA1", "codiId": "0" * 20}))

    push = _client(transport).create_push(
        amount_cents=2000,
        phone_number="5500000000",
        concept="Fiado",
        expiration_seconds=600,
        metadata=METADATA,
    )

    _, url, _, body = transport.calls[0]
    assert url.endswith("/codi/pn")
    assert body["amount"] == 20.0
    assert body["phoneNumber"] == "5500000000"
    assert push.transaction_id == "01TXFICTICIA1"


def test_crea_link_de_pago_con_el_cobro_como_referencia() -> None:
    transport = FakeTransport((200, {"id": "01LINKFICTICIO1", "url": "https://pagos.example/l/1"}))

    link = _client(transport).create_payment_link(
        amount_cents=9900,
        success_url="https://fiado.example/ok",
        back_url="https://fiado.example/volver",
        metadata=METADATA,
    )

    body = transport.calls[0][3]
    assert body["clientReferenceId"] == "cobro-demo-1"
    assert body["isMultiplePayments"] is False
    assert link.url == "https://pagos.example/l/1"


@pytest.mark.parametrize(
    "call",
    [
        lambda c: _create_qr(c, expiration_seconds=0),
        lambda c: _create_qr(c, amount_cents=0),
        lambda c: _create_qr(c, amount_cents=1.5),
        lambda c: c.create_push(
            amount_cents=100,
            phone_number="55-0000",
            concept="x",
            expiration_seconds=360,
            metadata=METADATA,
        ),
        lambda c: c.create_payment_link(
            amount_cents=100,
            success_url="http://fiado.example/ok",
            back_url="https://fiado.example/volver",
            metadata=METADATA,
        ),
        lambda c: c.get_transaction(" "),
    ],
)
def test_valida_antes_de_llamar_a_pey(call) -> None:
    transport = FakeTransport((201, {}))

    with pytest.raises(ValueError):
        call(_client(transport))
    assert transport.calls == []


# --- Consultas de conciliación ------------------------------------------------------


def test_lista_las_transacciones_de_un_qr_con_paginacion() -> None:
    transport = FakeTransport((200, {"items": [{"id": "01TX1"}], "nextToken": "pagina 2"}))

    page = _client(transport).list_qr_transactions("IDC/FICTICIO", next_token="pagina 1")

    method, url, _, body = transport.calls[0]
    assert method == "GET" and body is None
    assert url == "https://api.pey.mx/transaction/codi/qr/IDC%2FFICTICIO?nextToken=pagina+1"
    assert page.items == ({"id": "01TX1"},)
    assert page.next_token == "pagina 2"


def test_consulta_una_transaccion_y_las_de_la_llave() -> None:
    transport = FakeTransport(
        (200, {"id": "01TX1", "status": "PAID", "items": [], "nextToken": None})
    )
    client = _client(transport)

    assert client.get_transaction("01TX1")["status"] == "PAID"
    assert client.list_api_key_transactions().next_token is None
    assert [call[1] for call in transport.calls] == [
        "https://api.pey.mx/transaction/01TX1",
        "https://api.pey.mx/transaction/api-key",
    ]


def test_consulta_un_link_de_pago() -> None:
    transport = FakeTransport(
        (
            200,
            {
                "id": "01LINKFICTICIO1",
                "status": "PARTIAL",
                "clientReferenceId": "cobro-demo-1",
                "transactions": [{"transactionId": "01TX1", "amount": 10}],
            },
        )
    )

    link = _client(transport).get_payment_link("01LINKFICTICIO1")

    assert transport.calls[0][1] == "https://api.pey.mx/payment-link/01LINKFICTICIO1"
    assert (link.status, link.client_reference_id) == ("PARTIAL", "cobro-demo-1")
    assert link.transactions == ({"transactionId": "01TX1", "amount": 10},)


# --- Errores y reintentos ------------------------------------------------------------


def test_ante_429_reintenta_con_espera_creciente() -> None:
    sleeps: list[float] = []
    transport = FakeTransport(
        RATE_LIMIT, RATE_LIMIT, (201, {"id": "IDCFICTICIO0001", "qrString": "{...}"})
    )

    qr = _create_qr(_client(transport, sleeps))

    assert qr.id == "IDCFICTICIO0001"
    assert len(transport.calls) == 3
    assert sleeps == [1.0, 2.0]


def test_el_reintento_ante_429_tiene_tope() -> None:
    sleeps: list[float] = []
    transport = FakeTransport(RATE_LIMIT)

    with pytest.raises(PeyError) as caught:
        _create_qr(_client(transport, sleeps))

    assert len(transport.calls) == MAX_ATTEMPTS
    assert sleeps == [1.0, 2.0, 4.0]
    assert caught.value.error_type == "CALL_LIMIT_REACHED"
    assert caught.value.retryable


def test_otros_errores_no_se_reintentan_y_registran_type_y_request_id(
    caplog: pytest.LogCaptureFixture,
) -> None:
    transport = FakeTransport(
        (
            400,
            {
                "error": {
                    "message": "Monto",
                    "type": "INVALID_AMOUNT",
                    "requestId": "req-ficticio-2",
                }
            },
        )
    )

    with caplog.at_level(logging.WARNING), pytest.raises(PeyError) as caught:
        _create_qr(_client(transport))

    error = caught.value
    assert len(transport.calls) == 1
    assert (error.status, error.error_type, error.request_id) == (
        400,
        "INVALID_AMOUNT",
        "req-ficticio-2",
    )
    assert not error.retryable
    assert "INVALID_AMOUNT" in caplog.text and "req-ficticio-2" in caplog.text
    assert FAKE_API_KEY not in caplog.text and FAKE_API_KEY not in str(error)


def test_respuesta_exitosa_incompleta_es_un_error() -> None:
    with pytest.raises(PeyError):
        _create_qr(_client(FakeTransport((201, {"id": "IDCFICTICIO0003"}))))


@pytest.mark.parametrize(
    ("typed", "sent"),
    [("Jabón", "Jabon"), ("Peña", "Pena"), ("Hernández", "Hernandez")],
)
def test_el_concepto_viaja_a_pey_sin_acentos_en_el_qr_y_en_la_solicitud(
    typed: str, sent: str
) -> None:
    qr = FakeTransport((201, {"id": "IDCFICTICIO0004", "qrString": "{...}"}))
    push = FakeTransport((200, {"transactionId": "01TXFICTICIA2", "codiId": "0" * 20}))

    _create_qr(_client(qr), concept=typed)
    _client(push).create_push(
        amount_cents=2000,
        phone_number="5500000000",
        concept=typed,
        expiration_seconds=600,
        metadata=METADATA,
    )

    assert qr.calls[0][3]["concept"] == sent
    assert push.calls[0][3]["concept"] == sent


def test_un_concepto_largo_se_recorta_a_40_en_vez_de_fallar() -> None:
    transport = FakeTransport((201, {"id": "IDCFICTICIO0005", "qrString": "{...}"}))

    _create_qr(_client(transport), concept="x" * 41)

    assert transport.calls[0][3]["concept"] == "x" * 40
