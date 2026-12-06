"""Registro de entregas de webhook y pagos en la tabla única de DynamoDB."""

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from botocore.exceptions import ClientError

from fiado.application.ports import (
    Delivery,
    ExceptionNote,
    InboxResult,
    PaymentSource,
    StoredPayment,
)

# `expiresAt` es el TTL de la tabla: solo lo llevan los registros que deben
# borrarse solos. Los pagos no lo llevan nunca, y la vigencia de un cobro
# tampoco se guarda ahí (usa `validUntil`).
TTL_ATTRIBUTE = "expiresAt"
DELIVERY_RETENTION_SECONDS = 30 * 24 * 60 * 60
_NOT_EXISTS = "attribute_not_exists(PK)"
_CONDITION_FAILED = "ConditionalCheckFailed"


class DynamoDbPaymentInbox:
    def __init__(self, *, client: Any, table_name: str) -> None:
        self._client = client
        self._table = table_name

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
        pending = list(payments)
        duplicates: list[str] = []

        # Una sola transacción escribe la entrega y sus pagos. Si un pago ya
        # existía, se aparta y se reintenta con el resto; cada vuelta aparta al
        # menos uno, así que el ciclo termina.
        while delivery is not None or pending:
            puts = [self._delivery_put(delivery, received_at)] if delivery else []
            puts += [self._payment_put(item, delivery, source, received_at) for item in pending]
            # Las excepciones van al final para no mover los índices de arriba.
            # No llevan condición propia: existen solo si su entrega o su pago
            # se escriben en esta misma transacción.
            if delivery and delivery_exception:
                puts.append(
                    self._exception_put(
                        store_id,
                        f"WH#{delivery.id}",
                        delivery_exception,
                        received_at,
                        {"webhookId": delivery.id, "eventType": delivery.event_type},
                    )
                )
            puts += [
                self._exception_put(
                    item.store_id,
                    item.payment.transaction_id,
                    item.exception,
                    received_at,
                    {
                        "transactionId": item.payment.transaction_id,
                        "chargeId": item.payment.charge_id,
                        "metadataStoreId": item.payment.store_id,
                        "webhookId": delivery.id if delivery else None,
                    },
                    amount_cents=item.payment.amount_cents,
                )
                for item in pending
                if item.exception
            ]
            try:
                self._client.transact_write_items(TransactItems=[{"Put": put} for put in puts])
                break
            except ClientError as error:
                codes = _cancellation_codes(error)
                failed = [index for index, code in enumerate(codes) if code == _CONDITION_FAILED]
                if not failed or any(code not in (_CONDITION_FAILED, "None") for code in codes):
                    raise  # conflicto o límite: pey reintenta la entrega
                offset = 1 if delivery else 0
                if any(index >= offset + len(pending) for index in failed):
                    raise  # una excepción no lleva condición: no debería fallar
                if delivery and 0 in failed:
                    return InboxResult(duplicate_delivery=True)
                seen = {index - offset for index in failed}
                duplicates += [pending[i].payment.transaction_id for i in sorted(seen)]
                pending = [item for i, item in enumerate(pending) if i not in seen]

        return InboxResult(
            recorded=tuple(item.payment.transaction_id for item in pending),
            duplicates=tuple(duplicates),
        )

    def _delivery_put(self, delivery: Delivery, received_at: int) -> dict[str, Any]:
        item = {
            "PK": {"S": f"WH#{delivery.id}"},
            "SK": {"S": "WH"},
            "entity": {"S": "WebhookDelivery"},
            "eventType": {"S": delivery.event_type},
            "receivedAt": {"N": str(received_at)},
            TTL_ATTRIBUTE: {"N": str(received_at + DELIVERY_RETENTION_SECONDS)},
        }
        return {"TableName": self._table, "Item": item, "ConditionExpression": _NOT_EXISTS}

    def _exception_put(
        self,
        store_id: str,
        subject: str,
        note: ExceptionNote,
        received_at: int,
        attributes: dict[str, str | None],
        amount_cents: int | None = None,
    ) -> dict[str, Any]:
        """Excepción abierta: `STORE#<storeId>` / `EXC#<fecha>#<sujeto>`.

        Se consulta por negocio con `begins_with(SK, "EXC#")`, de la más antigua
        a la más reciente. El sujeto es el transactionId o `WH#<webhook-id>`.
        """
        moment = datetime.fromtimestamp(received_at, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        item: dict[str, Any] = {
            "PK": {"S": f"STORE#{store_id}"},
            "SK": {"S": f"EXC#{moment}#{subject}"},
            "entity": {"S": "Exception"},
            "status": {"S": "OPEN"},
            "reason": {"S": note.reason.value},
            "detail": {"S": note.detail},
            "createdAt": {"N": str(received_at)},
        }
        for name, value in attributes.items():
            if value is not None:
                item[name] = {"S": value}
        if amount_cents is not None:
            item["amountCents"] = {"N": str(amount_cents)}
        return {"TableName": self._table, "Item": item}

    def _payment_put(
        self,
        stored: StoredPayment,
        delivery: Delivery | None,
        source: PaymentSource,
        received_at: int,
    ) -> dict[str, Any]:
        payment = stored.payment
        item: dict[str, Any] = {
            "PK": {"S": f"STORE#{stored.store_id}"},
            "SK": {"S": f"PAY#{payment.transaction_id}"},
            "entity": {"S": "Payment"},
            "transactionId": {"S": payment.transaction_id},
            "channel": {"S": payment.channel.value},
            "amountCents": {"N": str(payment.amount_cents)},
            "source": {"S": source.value},
            "receivedAt": {"N": str(received_at)},
        }
        optional = {
            "webhookId": delivery.id if delivery else None,
            "eventType": delivery.event_type if delivery else None,
            "apiKeyId": payment.api_key_id,
            "numRef": payment.num_ref,
            "peyReference": payment.pey_reference,
            "chargeId": payment.charge_id,
        }
        for name, value in optional.items():
            if value is not None:
                item[name] = {"S": value}
        if payment.date_paid is not None:
            item["datePaid"] = {"N": str(payment.date_paid)}
        return {"TableName": self._table, "Item": item, "ConditionExpression": _NOT_EXISTS}


def _cancellation_codes(error: ClientError) -> list[str]:
    if error.response.get("Error", {}).get("Code") != "TransactionCanceledException":
        return []
    reasons = error.response.get("CancellationReasons") or []
    return [str(reason.get("Code", "None")) for reason in reasons]
