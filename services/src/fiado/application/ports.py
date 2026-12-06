"""Puertos: lo que los casos de uso necesitan del mundo exterior."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol

from fiado.domain.payments import PaymentNotification


class InvalidSignature(Exception):
    """La firma del webhook no corresponde al cuerpo recibido."""


class SignatureVerifier(Protocol):
    def verify(self, body: bytes, headers: Mapping[str, str]) -> None:
        """Lanza `InvalidSignature` si la firma o la marca de tiempo no son válidas."""


class PaymentSource(StrEnum):
    WEBHOOK = "WEBHOOK"
    RECONCILIATION = "RECONCILIATION"


@dataclass(frozen=True, slots=True)
class Delivery:
    """Una entrega de webhook, identificada por su encabezado `webhook-id`."""

    id: str
    event_type: str


class ExceptionReason(StrEnum):
    """Motivos por los que algo va a la bandeja de excepciones."""

    STORE_MISMATCH = "STORE_MISMATCH"
    """La metadata del pago trae un storeId distinto al de la instalación."""
    MALFORMED_EVENT = "MALFORMED_EVENT"
    """Evento con firma válida cuyo contenido no se pudo interpretar."""


@dataclass(frozen=True, slots=True)
class ExceptionNote:
    reason: ExceptionReason
    detail: str
    """Texto corto para quien revisa la bandeja. Nunca incluye el cuerpo recibido."""


@dataclass(frozen=True, slots=True)
class StoredPayment:
    store_id: str
    """Siempre el negocio configurado en la instalación, nunca el de la metadata."""
    payment: PaymentNotification
    exception: ExceptionNote | None = None
    """Si viene, se abre una excepción junto con el pago, solo si el pago es nuevo."""


@dataclass(frozen=True, slots=True)
class InboxResult:
    duplicate_delivery: bool = False
    recorded: tuple[str, ...] = ()
    """transactionId de los pagos nuevos."""
    duplicates: tuple[str, ...] = ()
    """transactionId de los pagos que ya existían. No cambian."""


class PaymentInbox(Protocol):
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
        """Registra la entrega y sus pagos de forma atómica e idempotente.

        - `store_id` es el negocio de la instalación; bajo él se guardan las
          excepciones de la entrega (`delivery_exception`), que se escriben en
          la misma transacción y solo si la entrega es nueva.

        - Entrega ya vista (`webhook-id`): `duplicate_delivery`, sin ningún efecto.
        - Pago ya visto (`transactionId`): queda en `duplicates`; el original no cambia.
        - `delivery` es `None` en la conciliación, que no llega por webhook.
        """


@dataclass(frozen=True, slots=True)
class QrCharge:
    id: str
    qr_string: str
    qr_image: str | None


@dataclass(frozen=True, slots=True)
class PushCharge:
    transaction_id: str
    codi_id: str


@dataclass(frozen=True, slots=True)
class PaymentLink:
    id: str
    url: str


@dataclass(frozen=True, slots=True)
class PaymentLinkStatus:
    id: str
    status: str
    client_reference_id: str | None
    transactions: tuple[Mapping[str, Any], ...]


@dataclass(frozen=True, slots=True)
class TransactionPage:
    items: tuple[Mapping[str, Any], ...]
    next_token: str | None


@dataclass(frozen=True, slots=True)
class ChargeMetadata:
    """Lo que pey devuelve en el webhook para localizar el cobro."""

    store_id: str
    charge_id: str
    extra: Mapping[str, str] = field(default_factory=dict)

    def as_dict(self) -> dict[str, str]:
        return {**self.extra, "storeId": self.store_id, "chargeId": self.charge_id}


class PeyGateway(Protocol):
    """La API de pey. Los montos entran en centavos; las consultas devuelven
    las transacciones tal como las entrega pey, para que el dominio las valide."""

    def create_qr(
        self,
        *,
        amount_cents: int,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
        generate_image: bool = False,
    ) -> QrCharge: ...

    def create_push(
        self,
        *,
        amount_cents: int,
        phone_number: str,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
    ) -> PushCharge: ...

    def create_payment_link(
        self,
        *,
        amount_cents: int,
        success_url: str,
        back_url: str,
        metadata: ChargeMetadata,
    ) -> PaymentLink: ...

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None) -> TransactionPage:
        """GET /transaction/codi/qr/{id}: 20 por página, las más recientes primero."""

    def get_transaction(self, transaction_id: str) -> Mapping[str, Any]:
        """GET /transaction/{id}."""

    def list_api_key_transactions(self, *, next_token: str | None = None) -> TransactionPage:
        """GET /transaction/api-key: hasta 80 por página, las más recientes primero."""

    def get_payment_link(self, payment_link_id: str) -> PaymentLinkStatus:
        """GET /payment-link/{id}."""
