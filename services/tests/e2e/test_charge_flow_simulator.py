"""Flujo de cobro de punta a punta en local, con el simulador de pey.

Levanta el servidor HTTP de desarrollo contra DynamoDB Local y recorre el
camino real: crear el cobro, recibir el webhook firmado por HTTP, guardarlo una
sola vez y conciliar. Nada se sustituye por dobles salvo pey.
"""

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from fiado.application.ports import ChargeMetadata
from fiado.infrastructure.pey_simulator import SimulatedPeyGateway
from fiado_local.emit import CASES, build_deliveries, send
from fiado_local.invoke import invoke
from fiado_local.server import create_server, load_routes
from fiado_local.table import prepare
from tests.fakes import FAKE_NOW, FAKE_WEBHOOK_SECRET

pytestmark = pytest.mark.integration


@pytest.fixture
def api(dynamodb_table, local_env):
    server = create_server(port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


@pytest.fixture
def simulator(local_env) -> SimulatedPeyGateway:
    return SimulatedPeyGateway(
        state_path=Path(local_env["PEY_SIMULATOR_STATE"]), clock=lambda: FAKE_NOW
    )


def _get(url: str, token: str | None = None) -> tuple[int, dict]:
    headers = {"authorization": f"Bearer {token}"} if token else {}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers)) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def _payments(dynamodb_table) -> dict[str, dict]:
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    return {i["transactionId"]["S"]: i for i in items if i["SK"]["S"].startswith("PAY#")}


def _emit(case: str, api: str, simulator: SimulatedPeyGateway, **kwargs):
    deliveries = build_deliveries(
        case, simulator=simulator, secret=FAKE_WEBHOOK_SECRET, store_id="tienda-demo", **kwargs
    )
    return [send(delivery, f"{api}/webhooks/pey") for delivery in deliveries], deliveries


def test_las_rutas_locales_responden_y_las_protegidas_piden_usuario(api) -> None:
    assert _get(f"{api}/health") == (200, {"status": "ok", "service": "fiado"})
    assert _get(f"{api}/api/health")[0] == 401
    assert _get(f"{api}/api/health", "token-inventado")[0] == 401
    assert _get(f"{api}/api/health", "dev-owner")[0] == 200
    assert _get(f"{api}/api/health", "dev-employee")[0] == 200
    assert _get(f"{api}/no-existe")[0] == 404
    routes = load_routes()
    public = {key for key, route in routes.items() if not route["auth"]}
    # Sin usuario solo van la salud, el webhook (firma) y /public (token del enlace).
    assert {key for key in public if "/public/" not in key} == {"GET /health", "POST /webhooks/pey"}
    for key, route in routes.items():
        path = key.split(" ")[1]
        if path.startswith("/public/"):
            assert key in public and route["handler"] == "fiado.entrypoints.public.handler"
        else:
            assert route["handler"] != "fiado.entrypoints.public.handler", key
    assert all(key.split(" ")[1].startswith("/api/") for key in set(routes) - public)


def test_cobro_con_qr_pago_webhook_y_conciliacion(api, simulator, dynamodb_table) -> None:
    # 1. Se crea el cobro por el mismo handler que en AWS.
    qr = invoke("pey_ops", {"action": "create_qr", "amountCents": 250})
    assert qr["peyQrId"].startswith("SIMQR")

    # 2. El cliente "paga" y pey avisa con un webhook firmado.
    [sent], [delivery] = _emit("normal", api, simulator, reference=qr["peyQrId"])
    assert (sent.status, json.loads(sent.body)) == (200, {"status": "RECORDED"})

    # 3. El pago quedó guardado una vez, con el monto en centavos y su cobro.
    payments = _payments(dynamodb_table)
    assert list(payments) == [delivery.event["transactionId"]]
    [payment] = payments.values()
    assert payment["amountCents"] == {"N": "250"}
    assert payment["chargeId"] == {"S": qr["chargeId"]}
    assert payment["peyReference"] == {"S": qr["peyQrId"]}
    assert payment["source"] == {"S": "WEBHOOK"}

    # 4. Verificar el pago después no cambia nada.
    verified = invoke("pey_ops", {"action": "verify", "channel": "QR", "reference": qr["peyQrId"]})
    assert verified["paidTransactions"] == 1
    assert verified["recorded"] == []
    assert verified["alreadyRecorded"] == [delivery.event["transactionId"]]
    assert len(_payments(dynamodb_table)) == 1


def test_sin_webhook_la_conciliacion_registra_el_pago(api, simulator, dynamodb_table) -> None:
    qr = invoke("pey_ops", {"action": "create_qr", "amountCents": 100})
    paid = simulator.pay(qr["peyQrId"])

    verified = invoke("pey_ops", {"action": "verify", "channel": "QR", "reference": qr["peyQrId"]})

    assert verified["recorded"] == [paid["transactionId"]]
    [payment] = _payments(dynamodb_table).values()
    assert payment["source"] == {"S": "RECONCILIATION"}


@pytest.mark.parametrize("event", ["qr", "pn", "link", "bank"])
def test_los_cuatro_eventos_se_aceptan(api, simulator, dynamodb_table, event: str) -> None:
    [sent], _ = _emit("normal", api, simulator, event=event)

    assert sent.status == 200
    assert json.loads(sent.body)["status"] == ("IGNORED" if event == "bank" else "RECORDED")
    assert len(_payments(dynamodb_table)) == (0 if event == "bank" else 1)


def test_webhook_duplicado_se_guarda_una_vez(api, simulator, dynamodb_table) -> None:
    sent, _ = _emit("duplicate", api, simulator)

    assert [json.loads(s.body)["status"] for s in sent] == ["RECORDED", "DUPLICATE"]
    assert [s.status for s in sent] == [200, 200]
    assert len(_payments(dynamodb_table)) == 1


def test_segundo_pago_del_mismo_qr_son_dos_pagos(api, simulator, dynamodb_table) -> None:
    sent, deliveries = _emit("second-payment", api, simulator)

    assert [json.loads(s.body)["status"] for s in sent] == ["RECORDED", "RECORDED"]
    payments = _payments(dynamodb_table)
    assert len(payments) == 2
    assert len({p["peyReference"]["S"] for p in payments.values()}) == 1


def test_monto_distinto_se_guarda_con_el_monto_recibido(api, simulator, dynamodb_table) -> None:
    [sent], _ = _emit("wrong-amount", api, simulator, amount_cents=5000)

    assert sent.status == 200
    [payment] = _payments(dynamodb_table).values()
    assert payment["amountCents"] == {"N": "5100"}


@pytest.mark.parametrize(
    ("case", "reason"),
    [("unknown-charge", "NO_ACTIVE_CHARGE"), ("foreign-api-key", "FOREIGN_API_KEY")],
)
def test_pago_sin_cobro_o_de_otra_llave_se_guarda_con_su_excepcion(
    api, simulator, dynamodb_table, case: str, reason: str
) -> None:
    [sent], [delivery] = _emit(case, api, simulator)

    assert sent.status == 200
    [payment] = _payments(dynamodb_table).values()
    assert payment["apiKeyId"] == {"S": delivery.event["apiKeyId"]}
    [exception] = _exceptions(dynamodb_table)
    assert exception["reason"] == {"S": reason}


def _exceptions(dynamodb_table) -> list[dict]:
    client, table = dynamodb_table
    items = client.scan(TableName=table, ConsistentRead=True)["Items"]
    return [item for item in items if item["SK"]["S"].startswith("EXC#")]


def test_store_id_ajeno_se_guarda_bajo_el_negocio_configurado_con_excepcion(
    api, simulator, dynamodb_table
) -> None:
    [sent], _ = _emit("foreign-store", api, simulator)

    assert (sent.status, json.loads(sent.body)) == (200, {"status": "RECORDED"})
    [payment] = _payments(dynamodb_table).values()
    assert payment["PK"] == {"S": "STORE#tienda-demo"}
    [exception] = _exceptions(dynamodb_table)
    assert exception["PK"] == {"S": "STORE#tienda-demo"}
    assert exception["reason"] == {"S": "STORE_MISMATCH"}


def test_evento_firmado_mal_formado_responde_200_y_abre_excepcion(
    api, simulator, dynamodb_table
) -> None:
    [sent], [delivery] = _emit("malformed", api, simulator)

    assert (sent.status, json.loads(sent.body)) == (200, {"status": "MALFORMED"})
    assert _payments(dynamodb_table) == {}
    [exception] = _exceptions(dynamodb_table)
    assert exception["reason"] == {"S": "MALFORMED_EVENT"}
    assert exception["webhookId"] == {"S": delivery.webhook_id}
    assert exception["detail"] == {"S": "Falta codiQrId"}


def test_base_nueva_limpia_el_simulador_y_base_existente_lo_conserva(
    simulator, dynamodb_table, local_env
) -> None:
    client, table = dynamodb_table
    state = Path(local_env["PEY_SIMULATOR_STATE"])
    simulator.create_qr(
        amount_cents=100,
        concept="Cobro ficticio",
        expiration_seconds=600,
        metadata=ChargeMetadata("tienda-demo", "cobro-huerfano"),
    )
    assert state.is_file()

    # La tabla ya existe: el entorno sigue vivo y el simulador no se toca.
    assert prepare(client, table, str(state)) == (False, False)
    assert state.is_file()

    # Tabla nueva, como al reiniciar DynamoDB Local en memoria: se limpia.
    other = f"{table}-nueva"
    try:
        assert prepare(client, other, str(state)) == (True, True)
        assert not state.exists()
        assert prepare(client, other, str(state)) == (False, False)
    finally:
        client.delete_table(TableName=other)


def test_firma_invalida_se_rechaza_y_no_guarda_nada(api, simulator, dynamodb_table) -> None:
    [sent], _ = _emit("invalid-signature", api, simulator)

    assert (sent.status, json.loads(sent.body)) == (401, {"status": "INVALID_SIGNATURE"})
    client, table = dynamodb_table
    assert client.scan(TableName=table, ConsistentRead=True)["Items"] == []


def test_el_emisor_cubre_todos_los_casos_pedidos() -> None:
    assert set(CASES) == {
        "normal",
        "duplicate",
        "second-payment",
        "late-payment",
        "wrong-amount",
        "unknown-charge",
        "foreign-api-key",
        "foreign-store",
        "malformed",
        "invalid-signature",
    }
