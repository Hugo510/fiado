"""Pagos avisados por pey, ya validados y con el monto en centavos.

Un pago llega por dos caminos con formas distintas: el webhook y la consulta de
conciliación. Aquí ambos se reducen al mismo `PaymentNotification`.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from fiado.domain.money import InvalidAmount, pesos_to_cents

QR_PAYMENT_RECEIVED = "codi.qr.payment_received"
PUSH_PAYMENT_RECEIVED = "codi.pn.payment_received"
PAYMENT_LINK_STATUS_UPDATED = "payment_link.status_updated"
BANK_ACCOUNT_UPDATED = "bank.account.updated"


class Channel(StrEnum):
    QR = "QR"
    PUSH = "PUSH"
    LINK = "LINK"


# `payableType` de una transacción consultada en pey.
_CHANNEL_BY_PAYABLE_TYPE = {
    "API_CODI_QR": Channel.QR,
    "API_CODI_PN": Channel.PUSH,
    "PAYMENT_LINK": Channel.LINK,
}


class InvalidPaymentNotification(ValueError):
    """El aviso dice ser un pago pero le faltan datos o vienen mal formados."""


@dataclass(frozen=True, slots=True)
class PaymentNotification:
    transaction_id: str
    channel: Channel
    amount_cents: int
    """Monto que cuenta contra la deuda. En links es la base, sin propina ni comisión."""
    pey_reference: str | None
    """Lo que se busca en GSI2: id del QR, transactionId de la solicitud o id del link."""
    api_key_id: str | None = None
    date_paid: int | None = None
    num_ref: str | None = None
    store_id: str | None = None
    charge_id: str | None = None
    demo: bool = False
    """Pago simulado de la tienda de demostración: no se movió dinero."""

    @property
    def date_paid_seconds(self) -> int | None:
        """`datePaid` en segundos. Acepta milisegundos por si pey los envía así."""
        if self.date_paid is None or self.date_paid <= 0:
            return None
        return self.date_paid // 1000 if self.date_paid > 100_000_000_000 else self.date_paid


def payments_from_webhook_event(event: Mapping[str, Any]) -> list[PaymentNotification]:
    """Pagos contenidos en un evento de webhook. Lista vacía si el evento no trae pagos."""
    event_type = event.get("type")
    api_key_id = _text(event.get("apiKeyId"))

    if event_type == QR_PAYMENT_RECEIVED:
        reference = _text(event.get("codiQrId"))
        if reference is None:
            raise InvalidPaymentNotification("Falta codiQrId")
        return [_payment(event, Channel.QR, reference, api_key_id=api_key_id)]

    if event_type == PUSH_PAYMENT_RECEIVED:
        # La solicitud al celular no trae otro identificador: su referencia es la transacción.
        return [_payment(event, Channel.PUSH, _text(event.get("transactionId")), api_key_id)]

    if event_type == PAYMENT_LINK_STATUS_UPDATED:
        link_id = _text(event.get("paymentLinkId"))
        if link_id is None:
            raise InvalidPaymentNotification("Falta paymentLinkId")
        transactions = event.get("transactions") or []
        if not isinstance(transactions, list):
            raise InvalidPaymentNotification("transactions no es una lista")
        return [
            _payment(
                transaction,
                Channel.LINK,
                link_id,
                api_key_id=api_key_id,
                client_reference_id=_text(event.get("clientReferenceId")),
            )
            for transaction in transactions
        ]

    return []


def payment_from_transaction(
    transaction: Mapping[str, Any],
    *,
    channel: Channel | None = None,
    reference: str | None = None,
    client_reference_id: str | None = None,
) -> PaymentNotification | None:
    """Pago a partir de una transacción consultada en pey. `None` si aún no está pagada.

    Las consultas usan `id` y `status`; las transacciones dentro de un link de
    pago usan `transactionId` y solo aparecen ya liquidadas.
    """
    if not isinstance(transaction, Mapping):
        raise InvalidPaymentNotification("La transacción no es un objeto")
    status = transaction.get("status")
    if status is not None and status != "PAID":
        return None
    channel = channel or _CHANNEL_BY_PAYABLE_TYPE.get(str(transaction.get("payableType")))
    if channel is None:
        raise InvalidPaymentNotification("No se puede determinar el canal de la transacción")
    transaction_id = _text(transaction.get("transactionId")) or _text(transaction.get("id"))
    if channel is Channel.PUSH:
        reference = transaction_id
    return _payment(
        {**transaction, "transactionId": transaction_id},
        channel,
        reference or _text(transaction.get("payableId")),
        client_reference_id=client_reference_id,
    )


def _payment(
    data: object,
    channel: Channel,
    reference: str | None,
    api_key_id: str | None = None,
    client_reference_id: str | None = None,
) -> PaymentNotification:
    if not isinstance(data, Mapping):
        raise InvalidPaymentNotification("La transacción no es un objeto")
    transaction_id = _text(data.get("transactionId"))
    if transaction_id is None:
        raise InvalidPaymentNotification("Falta transactionId")

    # En links, `amount` incluye propina y comisión; la base es lo que salda la deuda.
    breakdown = data.get("amountBreakdown")
    amount = breakdown.get("base") if isinstance(breakdown, Mapping) else None
    try:
        amount_cents = pesos_to_cents(data.get("amount") if amount is None else amount)
    except InvalidAmount as error:
        raise InvalidPaymentNotification(str(error)) from error
    if amount_cents <= 0:
        raise InvalidPaymentNotification("El monto recibido debe ser mayor a cero")

    date_paid = data.get("datePaid")
    own = _own_metadata(data.get("metadata"))
    return PaymentNotification(
        transaction_id=transaction_id,
        channel=channel,
        amount_cents=amount_cents,
        pey_reference=reference,
        api_key_id=api_key_id,
        date_paid=date_paid if type(date_paid) is int else None,
        num_ref=_text(data.get("numRef")),
        store_id=_text(own.get("storeId")),
        # En links, clientReferenceId es el chargeId y manda sobre la metadata.
        charge_id=client_reference_id or _text(own.get("chargeId")),
    )


def _own_metadata(metadata: object) -> Mapping[str, Any]:
    """La metadata que enviamos al crear el cobro.

    pey la devuelve en `metadata.externalMetadata`, con todos los valores como
    texto, junto a datos bancarios que no se usan. Puede no venir: entonces el
    cobro se localiza solo por la referencia de pey.
    """
    if not isinstance(metadata, Mapping):
        return {}
    external = metadata.get("externalMetadata")
    return external if isinstance(external, Mapping) else {}


def _text(value: object) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None
