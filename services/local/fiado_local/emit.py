"""Emite webhooks firmados contra la API local, como los enviaría pey.

Usa el simulador para crear y "pagar" cobros, firma cada aviso con Standard
Webhooks y el secreto de prueba de `.env.local`, y lo envía a
POST /webhooks/pey. La verificación de firma del servidor no se desactiva.

    python -m fiado_local.emit normal                 # pago de un QR nuevo
    python -m fiado_local.emit normal --event pn      # qr | pn | link | bank
    python -m fiado_local.emit normal --reference ID  # paga un cobro ya creado
    python -m fiado_local.emit duplicate              # mismo webhook-id dos veces
    python -m fiado_local.emit second-payment         # dos pagos del mismo QR
    python -m fiado_local.emit late-payment --charge ID  # paga un cobro vencido o cancelado
    python -m fiado_local.emit wrong-amount           # monto distinto al del cobro
    python -m fiado_local.emit unknown-charge         # cobro que no existe
    python -m fiado_local.emit foreign-api-key        # apiKeyId de otra llave
    python -m fiado_local.emit foreign-store          # metadata con otro storeId
    python -m fiado_local.emit malformed              # firmado pero sin codiQrId
    python -m fiado_local.emit invalid-signature      # firmado con otro secreto

Dos casos no envían nada: dejan armada una falla del simulador para la
siguiente llamada que haga la aplicación.

    python -m fiado_local.emit push-rejected          # la siguiente solicitud al celular falla
    python -m fiado_local.emit rate-limited --times 2 # las siguientes 2 llamadas a pey dan 429
    python -m fiado_local.emit push-rejected --times 0  # quita la falla
"""

import argparse
import base64
import json
import os
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fiado.application.ports import ChargeMetadata
from fiado.entrypoints import bootstrap
from fiado.infrastructure.pey_simulator import FAULTS, SimulatedPeyGateway
from fiado.infrastructure.webhook_verifier import (
    DEFAULT_SECRET_FORMAT,
    SECRET_FORMAT_VARIABLE,
    SecretFormat,
    build_webhook,
    parse_secret_format,
)
from fiado_local.env import load_env, require_local

CASES = (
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
)
EVENTS = ("qr", "pn", "link", "bank")
DEFAULT_AMOUNT_CENTS = 15050
FOREIGN_API_KEY_ID = "01LLAVEAJENAFICTICIA000001"
# Secreto distinto al configurado, para el caso de firma inválida.
WRONG_SECRET = "whsec_" + base64.b64encode(b"otro-secreto-ficticio-de-prueba!").decode()


@dataclass(frozen=True, slots=True)
class Delivery:
    """Un aviso listo para enviar."""

    event: dict[str, Any]
    webhook_id: str
    secret: str
    note: str


@dataclass(frozen=True, slots=True)
class Sent:
    note: str
    webhook_id: str
    status: int
    body: str


def _webhook_id() -> str:
    return f"msg_sim_{uuid.uuid4().hex[:16]}"


def _create(simulator: SimulatedPeyGateway, kind: str, amount_cents: int, store_id: str) -> str:
    metadata = ChargeMetadata(store_id=store_id, charge_id=f"cobro-sim-{uuid.uuid4().hex[:8]}")
    if kind == "pn":
        return simulator.create_push(
            amount_cents=amount_cents,
            phone_number="5500000000",
            concept="Fiado simulado",
            expiration_seconds=360,
            metadata=metadata,
        ).transaction_id
    if kind == "link":
        return simulator.create_payment_link(
            amount_cents=amount_cents,
            success_url="https://fiado.example/ok",
            back_url="https://fiado.example/volver",
            metadata=metadata,
        ).id
    return simulator.create_qr(
        amount_cents=amount_cents,
        concept="Fiado simulado",
        expiration_seconds=360,
        metadata=metadata,
    ).id


def _bank_event() -> dict[str, Any]:
    return {
        "type": "bank.account.updated",
        "bankAccountId": "01CUENTASIMULADA0000000001",
        "name": "Abarrotes Ficticios SA de CV",
        "ownerType": "API_KEY",
        "ownerId": "01SIMULADORAPIKEY000000001",
        "codiStatus": "ACTIVE",
        "clabe": "000000000000000000",
        "entity": "BUSINESS",
    }


def build_deliveries(
    case: str,
    *,
    simulator: SimulatedPeyGateway,
    secret: str,
    store_id: str,
    event: str = "qr",
    reference: str | None = None,
    amount_cents: int = DEFAULT_AMOUNT_CENTS,
) -> list[Delivery]:
    """Arma los avisos de un caso. Crea en el simulador los cobros que hagan falta."""
    if case not in CASES:
        raise ValueError(f"Caso desconocido: {case}")

    def charge(kind: str = "qr") -> str:
        return reference or _create(simulator, kind, amount_cents, store_id)

    if case == "normal":
        if event == "bank":
            return [Delivery(_bank_event(), _webhook_id(), secret, "cuenta bancaria activa")]
        return [
            Delivery(simulator.pay(charge(event)), _webhook_id(), secret, f"pago normal ({event})")
        ]

    if case == "duplicate":
        delivery = Delivery(simulator.pay(charge()), _webhook_id(), secret, "primera entrega")
        repeated = Delivery(delivery.event, delivery.webhook_id, secret, "misma entrega otra vez")
        return [delivery, repeated]

    if case == "second-payment":
        qr = charge()
        return [
            Delivery(simulator.pay(qr), _webhook_id(), secret, "primer pago del QR"),
            Delivery(simulator.pay(qr), _webhook_id(), secret, "segundo pago del mismo QR"),
        ]

    if case == "late-payment":
        # El banco entrega el pago cuando el cobro ya no está vigente en Fiado.
        if reference is None:
            raise ValueError("late-payment necesita un cobro existente: usa --charge o --reference")
        return [Delivery(simulator.pay(reference), _webhook_id(), secret, "pago tardío")]

    if case == "wrong-amount":
        qr = charge()
        paid = simulator.pay(qr, amount_cents=amount_cents + 100)
        return [Delivery(paid, _webhook_id(), secret, "monto distinto al esperado")]

    if case == "unknown-charge":
        paid = simulator.pay(_create(simulator, "qr", amount_cents, store_id))
        paid["codiQrId"] = f"SIMQRINEXISTENTE{uuid.uuid4().hex[:8].upper()}"
        paid["metadata"]["externalMetadata"]["chargeId"] = "cobro-que-no-existe"
        return [Delivery(paid, _webhook_id(), secret, "cobro inexistente")]

    if case == "foreign-api-key":
        paid = simulator.pay(charge())
        paid["apiKeyId"] = FOREIGN_API_KEY_ID
        return [Delivery(paid, _webhook_id(), secret, "apiKeyId ajeno")]

    if case == "foreign-store":
        paid = simulator.pay(charge())
        paid["metadata"]["externalMetadata"]["storeId"] = "otra-tienda-ficticia"
        return [Delivery(paid, _webhook_id(), secret, "storeId ajeno en la metadata")]

    if case == "malformed":
        paid = simulator.pay(charge())
        del paid["codiQrId"]
        return [Delivery(paid, _webhook_id(), secret, "firmado pero mal formado")]

    paid = simulator.pay(charge())
    return [Delivery(paid, _webhook_id(), WRONG_SECRET, "firma inválida")]


def sign(
    delivery: Delivery, secret_format: SecretFormat = DEFAULT_SECRET_FORMAT
) -> tuple[bytes, dict[str, str]]:
    body = json.dumps(delivery.event)
    now = datetime.now(tz=UTC)
    return body.encode("utf-8"), {
        "content-type": "application/json",
        "webhook-id": delivery.webhook_id,
        "webhook-timestamp": str(int(now.timestamp())),
        "webhook-signature": build_webhook(delivery.secret, secret_format).sign(
            delivery.webhook_id, now, body
        ),
    }


def send(delivery: Delivery, url: str, secret_format: SecretFormat = DEFAULT_SECRET_FORMAT) -> Sent:
    body, headers = sign(delivery, secret_format)
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310
            status, text = response.status, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        status, text = error.code, error.read().decode("utf-8")
    except urllib.error.URLError as error:
        raise SystemExit(
            f"No hay respuesta en {url}. ¿Está en marcha la API local (npm run dev)?"
        ) from error
    return Sent(delivery.note, delivery.webhook_id, status, text)


def charge_target(charge_id: str) -> tuple[str, str, int, str] | None:
    """Referencia de pey, tipo de evento, monto y estado de un cobro de la tabla local."""
    import boto3

    item = (
        boto3.client("dynamodb")
        .get_item(
            TableName=os.environ["TABLE_NAME"],
            Key={
                "PK": {"S": f"STORE#{os.environ['STORE_ID']}"},
                "SK": {"S": f"CHARGE#{charge_id}"},
            },
            ConsistentRead=True,
        )
        .get("Item")
    )
    if not item or "peyReference" not in item:
        return None
    event = {"QR": "qr", "PUSH": "pn", "LINK": "link"}[item["channel"]["S"]]
    return item["peyReference"]["S"], event, int(item["amountCents"]["N"]), item["status"]["S"]


def main() -> None:
    parser = argparse.ArgumentParser(description="Emite webhooks firmados contra la API local.")
    parser.add_argument("case", choices=CASES + FAULTS)
    parser.add_argument("--times", type=int, default=1, help="Cuántas llamadas fallan")
    parser.add_argument("--event", choices=EVENTS, default="qr")
    parser.add_argument("--reference", help="Cobro existente en el simulador")
    parser.add_argument(
        "--charge", help="Id de un cobro creado desde la aplicación: usa su referencia y monto"
    )
    parser.add_argument("--amount-cents", type=int, default=DEFAULT_AMOUNT_CENTS)
    parser.add_argument("--url", help="Por defecto, la API local")
    arguments = parser.parse_args()

    load_env()
    require_local()
    if arguments.charge:
        found = charge_target(arguments.charge)
        if found is None:
            raise SystemExit(f"No existe el cobro {arguments.charge} o aún no tiene referencia.")
        arguments.reference, arguments.event, arguments.amount_cents, status = found
        if arguments.case == "late-payment" and status == "PENDING":
            raise SystemExit(
                "Ese cobro sigue pendiente. Cancélalo en la aplicación o espera a que venza, "
                "y vuelve a emitir el pago tardío."
            )
    port = os.environ.get("LOCAL_API_PORT", "8787")
    url = arguments.url or f"http://localhost:{port}/webhooks/pey"
    # El pago ocurre a la hora que marca el reloj compartido con la API local.
    simulator = SimulatedPeyGateway(
        state_path=Path(os.environ["PEY_SIMULATOR_STATE"]), clock=bootstrap._clock
    )
    if arguments.case in FAULTS:
        simulator.arm(arguments.case, arguments.times)
        print(
            f"Falla «{arguments.case}» armada para {arguments.times} llamada(s)."
            if arguments.times > 0
            else f"Falla «{arguments.case}» quitada."
        )
        return
    deliveries = build_deliveries(
        arguments.case,
        simulator=simulator,
        secret=os.environ["PEY_WEBHOOK_SECRET"],
        store_id=os.environ["STORE_ID"],
        event=arguments.event,
        reference=arguments.reference,
        amount_cents=arguments.amount_cents,
    )
    secret_format = parse_secret_format(os.environ.get(SECRET_FORMAT_VARIABLE))
    for delivery in deliveries:
        sent = send(delivery, url, secret_format)
        reference = delivery.event.get("codiQrId") or delivery.event.get("paymentLinkId") or ""
        print(f"{sent.note}: HTTP {sent.status} {sent.body}  [{sent.webhook_id}] {reference}")


if __name__ == "__main__":
    main()
