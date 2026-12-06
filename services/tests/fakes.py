"""Dobles de prueba y fixtures. Todos los datos son ficticios."""

import base64
import copy
import json
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from standardwebhooks.webhooks import Webhook

from fiado.application.ports import (
    Delivery,
    ExceptionNote,
    InboxResult,
    PaymentLinkStatus,
    PaymentSource,
    StoredPayment,
    TransactionPage,
)
from fiado.application.receive_pey_webhook import ReceivePeyWebhook
from fiado.application.record_payments import RecordPeyPayments
from fiado.infrastructure.webhook_verifier import (
    DEFAULT_SECRET_FORMAT,
    SecretFormat,
    StandardWebhooksVerifier,
)

# Secreto ficticio con el formato del estándar: whsec_ + base64.
FAKE_WEBHOOK_SECRET = "whsec_" + base64.b64encode(b"secreto-ficticio-de-pruebas-0001").decode()
FAKE_NOW = 1_800_000_000
# El negocio de la instalación. Las fixtures traen este mismo storeId.
DEFAULT_STORE = "tienda-demo"
_FIXTURES = Path(__file__).parent / "fixtures"

QR_EVENT = "codi_qr_payment_received"
PUSH_EVENT = "codi_pn_payment_received"
LINK_EVENT = "payment_link_status_updated"
BANK_EVENT = "bank_account_updated"


def fixture(name: str, **overrides: Any) -> dict[str, Any]:
    """Carga uno de los cuatro eventos de ejemplo, con cambios opcionales."""
    event = json.loads((_FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    event.update(copy.deepcopy(overrides))
    return event


class InMemoryPaymentInbox:
    """Misma semántica que el adaptador de DynamoDB, en memoria."""

    def __init__(self) -> None:
        self.deliveries: dict[str, str] = {}
        self.payments: dict[tuple[str, str], StoredPayment] = {}
        self.sources: dict[str, PaymentSource] = {}
        self.exceptions: list[tuple[str, str, ExceptionNote]] = []
        """(storeId, sujeto, nota). El sujeto es el transactionId o WH#<webhook-id>."""

    def record(
        self,
        *,
        delivery: Delivery | None,
        payments: Sequence[StoredPayment],
        source: PaymentSource,
        received_at: int,
        store_id: str,
        delivery_exception: ExceptionNote | None = None,
    ) -> InboxResult:
        if delivery is not None:
            if delivery.id in self.deliveries:
                return InboxResult(duplicate_delivery=True)
            self.deliveries[delivery.id] = delivery.event_type
            if delivery_exception:
                self.exceptions.append((store_id, f"WH#{delivery.id}", delivery_exception))
        recorded, duplicates = [], []
        for stored in payments:
            key = (stored.store_id, stored.payment.transaction_id)
            if key in self.payments:
                duplicates.append(stored.payment.transaction_id)
            else:
                self.payments[key] = stored
                self.sources[stored.payment.transaction_id] = source
                if stored.exception:
                    self.exceptions.append(
                        (stored.store_id, stored.payment.transaction_id, stored.exception)
                    )
                recorded.append(stored.payment.transaction_id)
        return InboxResult(recorded=tuple(recorded), duplicates=tuple(duplicates))

    def amounts(self) -> dict[str, int]:
        return {key[1]: stored.payment.amount_cents for key, stored in self.payments.items()}


def recorder(inbox: InMemoryPaymentInbox) -> RecordPeyPayments:
    return RecordPeyPayments(inbox=inbox, store_id=DEFAULT_STORE, clock=lambda: FAKE_NOW)


def webhook_use_case(
    inbox: InMemoryPaymentInbox,
    secret=lambda: FAKE_WEBHOOK_SECRET,
    secret_format: SecretFormat = DEFAULT_SECRET_FORMAT,
):
    return ReceivePeyWebhook(
        verifier=StandardWebhooksVerifier(secret, secret_format), recorder=recorder(inbox)
    )


def signed_request(
    event: dict[str, Any] | str,
    *,
    webhook_id: str = "msg_ficticio_0001",
    secret: str | bytes = FAKE_WEBHOOK_SECRET,
    timestamp: int | None = None,
) -> tuple[bytes, dict[str, str]]:
    """Cuerpo y encabezados firmados como los enviaría pey."""
    body = event if isinstance(event, str) else json.dumps(event)
    moment = datetime.fromtimestamp(timestamp, tz=UTC) if timestamp else datetime.now(tz=UTC)
    headers = {
        "webhook-id": webhook_id,
        "webhook-timestamp": str(int(moment.timestamp())),
        "webhook-signature": Webhook(secret).sign(webhook_id, moment, body),
    }
    return body.encode("utf-8"), headers


class FakePeyGateway:
    """Doble de las consultas de pey para la conciliación."""

    def __init__(
        self,
        *,
        qr_pages: Sequence[TransactionPage] = (),
        transactions: Mapping[str, Mapping[str, Any]] | None = None,
        links: Mapping[str, PaymentLinkStatus] | None = None,
    ) -> None:
        self._qr_pages = list(qr_pages)
        self._transactions = dict(transactions or {})
        self._links = dict(links or {})
        self.calls: list[tuple[str, str, str | None]] = []

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None):
        self.calls.append(("qr", qr_id, next_token))
        return self._qr_pages[len([c for c in self.calls if c[0] == "qr"]) - 1]

    def get_transaction(self, transaction_id: str):
        self.calls.append(("transaction", transaction_id, None))
        return self._transactions[transaction_id]

    def get_payment_link(self, payment_link_id: str):
        self.calls.append(("link", payment_link_id, None))
        return self._links[payment_link_id]
