"""Registro de entregas de webhook y pagos en la tabla única de DynamoDB."""

import base64
import binascii
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from botocore.exceptions import ClientError

from fiado.application.ports import (
    PAYMENT_HELD_EVENT,
    Delivery,
    DemoSourceNotAllowed,
    ExceptionNote,
    InboxResult,
    PaymentSource,
    Settlement,
    SettlementConflict,
    StoredPayment,
    counter_event_type,
)
from fiado.domain.charges import ChargeKind, ChargeOrigin
from fiado.infrastructure.dynamodb_receipts import folio_item, receipt_item
from fiado.infrastructure.event_keys import event_sort_key

OPEN_EXCEPTIONS_INDEX_KEY = "EXCOPEN"
"""Partición del índice 1 con los casos de «Por revisar» que siguen abiertos."""

# `expiresAt` es el TTL de la tabla: solo lo llevan los registros que deben
# borrarse solos. Los pagos no lo llevan nunca, y la vigencia de un cobro
# tampoco se guarda ahí (usa `validUntil`).
TTL_ATTRIBUTE = "expiresAt"
DELIVERY_RETENTION_SECONDS = 30 * 24 * 60 * 60
EVENT_RETENTION_SECONDS = 24 * 60 * 60
APPLIED_ON_RETRY_NOTE = "Aplicado al reintentar."
"""Con esta nota se cierra el caso de un pago que se aplicó desde «Por revisar»."""
_NOT_EXISTS = "attribute_not_exists(PK)"
_CONDITION_FAILED = "ConditionalCheckFailed"


class DynamoDbPaymentInbox:
    def __init__(self, *, client: Any, table_name: str, allow_demo: bool = False) -> None:
        self._client = client
        self._table = table_name
        # Solo la tienda de demostración construye una bandeja que acepta pagos simulados.
        self._allow_demo = allow_demo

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
        if source is PaymentSource.DEMO and not self._allow_demo:
            raise DemoSourceNotAllowed("Esta tabla no guarda pagos de demostración")
        pending = list(payments)
        duplicates: list[str] = []

        # Una sola transacción escribe la entrega, sus pagos y lo que cada pago
        # provoca: su excepción o el cobro saldado. Si un pago ya existía, se
        # aparta con todo lo suyo y se reintenta con el resto; cada vuelta
        # aparta al menos uno, así que el ciclo termina.
        while delivery is not None or pending:
            # (clase, posición del pago en `pending`, operación)
            ops: list[tuple[str, int | None, dict[str, Any]]] = []
            if delivery:
                ops.append(("delivery", None, {"Put": self._delivery_put(delivery, received_at)}))
                if delivery_exception:
                    put = self._exception_put(
                        store_id,
                        f"WH#{delivery.id}",
                        delivery_exception,
                        received_at,
                        {"webhookId": delivery.id, "eventType": delivery.event_type},
                    )
                    ops.append(("effect", None, {"Put": put}))
                    held = self._held_event_put(store_id, f"WH-{delivery.id}", received_at, 0)
                    ops.append(("effect", None, {"Put": held}))
            for position, item in enumerate(pending):
                put = self._payment_put(item, delivery, source, received_at)
                ops.append(("payment", position, {"Put": put}))
                # Los efectos no llevan condición sobre el pago: existen solo si
                # su pago se escribe en esta misma transacción.
                if item.exception:
                    put = self._exception_put(
                        item.store_id,
                        item.payment.transaction_id,
                        item.exception,
                        received_at,
                        {
                            "transactionId": item.payment.transaction_id,
                            "chargeId": item.exception.charge_id or item.payment.charge_id,
                            "metadataStoreId": item.payment.store_id,
                            "webhookId": delivery.id if delivery else None,
                            "channel": item.payment.channel.value,
                        },
                        amount_cents=item.payment.amount_cents,
                    )
                    ops.append(("effect", position, {"Put": put}))
                    held = self._held_event_put(
                        item.store_id,
                        item.payment.transaction_id,
                        received_at,
                        item.payment.amount_cents,
                    )
                    ops.append(("effect", position, {"Put": held}))
                if item.settlement:
                    ops += [
                        ("settle", position, op)
                        for op in self._settlement_ops(item, item.settlement, received_at)
                    ]
            try:
                self._client.transact_write_items(TransactItems=[op for _, _, op in ops])
                break
            except ClientError as error:
                codes = _cancellation_codes(error)
                failed = [ops[i] for i, code in enumerate(codes) if code == _CONDITION_FAILED]
                if not failed or any(code not in (_CONDITION_FAILED, "None") for code in codes):
                    raise  # conflicto o límite: pey reintenta la entrega
                kinds = {kind for kind, _, _ in failed}
                if "delivery" in kinds:
                    return InboxResult(duplicate_delivery=True)
                seen = {position for kind, position, _ in failed if kind == "payment"}
                if not seen:
                    if "settle" in kinds:
                        # El cobro o sus deudas cambiaron desde que se leyeron.
                        raise SettlementConflict() from error
                    raise  # una excepción no lleva condición: no debería fallar
                duplicates += [pending[i].payment.transaction_id for i in sorted(seen)]
                pending = [item for i, item in enumerate(pending) if i not in seen]

        return InboxResult(
            recorded=tuple(item.payment.transaction_id for item in pending),
            duplicates=tuple(duplicates),
        )

    def apply_held(self, stored: StoredPayment, *, exception_id: str, by: str, at: int) -> None:
        settlement = stored.settlement
        sort_key = exception_sort_key(exception_id)
        if settlement is None or sort_key is None:
            raise SettlementConflict()
        key = {"S": f"STORE#{stored.store_id}"}
        receipt = settlement.receipt
        names = {"#s": "status"}
        ops: list[dict[str, Any]] = [
            {
                "Update": {
                    "TableName": self._table,
                    "Key": {"PK": key, "SK": {"S": f"PAY#{stored.payment.transaction_id}"}},
                    "UpdateExpression": (
                        "SET settled = :yes, paidAt = :at, receiptId = :rc, folio = :folio, "
                        "chargeId = :charge, customerId = :customer, customerName = :name "
                        "REMOVE exceptionReason"
                    ),
                    # El pago existe y sigue sin aplicar: nunca se aplica dos veces.
                    "ConditionExpression": "settled = :no",
                    "ExpressionAttributeValues": {
                        ":yes": {"BOOL": True},
                        ":no": {"BOOL": False},
                        ":at": {"N": str(settlement.paid_at)},
                        ":rc": {"S": receipt.id},
                        ":folio": {"S": receipt.folio},
                        ":charge": {"S": settlement.charge.id},
                        ":customer": {"S": settlement.charge.customer_id},
                        ":name": {"S": settlement.customer_name},
                    },
                }
            },
            {
                "Update": {
                    "TableName": self._table,
                    "Key": {"PK": key, "SK": {"S": sort_key}},
                    "UpdateExpression": (
                        "SET #s = :to, resolvedAt = :at, resolvedBy = :by, resolutionNote = :note "
                        "REMOVE GSI1PK, GSI1SK"
                    ),
                    "ConditionExpression": "#s = :from",
                    "ExpressionAttributeNames": names,
                    "ExpressionAttributeValues": {
                        ":to": {"S": "RESOLVED"},
                        ":from": {"S": "OPEN"},
                        ":at": {"N": str(at)},
                        ":by": {"S": by},
                        ":note": {"S": f"{APPLIED_ON_RETRY_NOTE} Comprobante {receipt.folio}."},
                    },
                }
            },
            *self._settlement_ops(stored, settlement, at),
        ]
        try:
            self._client.transact_write_items(TransactItems=ops)
        except ClientError as error:
            codes = _cancellation_codes(error)
            if _CONDITION_FAILED in codes and all(
                code in (_CONDITION_FAILED, "None") for code in codes
            ):
                raise SettlementConflict() from error
            raise

    def _settlement_ops(
        self, stored: StoredPayment, settlement: Settlement, received_at: int
    ) -> list[dict[str, Any]]:
        """Saldar: cada nota recibe lo suyo, baja el saldo, nace el comprobante y sale el aviso.

        Si el pago salda su cobro, el cobro pasa a PAID y lo que tenía apartado
        se convierte en pagado. Un pago tardío o adicional no cambia su cobro:
        sale de lo disponible de las notas.
        """
        charge = settlement.charge
        receipt = settlement.receipt
        amount = settlement.amount_cents
        key = {"S": f"STORE#{stored.store_id}"}
        paid_at = {"N": str(settlement.paid_at)}
        ops: list[dict[str, Any]] = []
        if settlement.settles_charge:
            ops.append(
                {
                    "Update": {
                        "TableName": self._table,
                        "Key": {"PK": key, "SK": {"S": f"CHARGE#{charge.id}"}},
                        "UpdateExpression": (
                            "SET #s = :paid, paidAt = :at, transactionId = :tx, receiptId = :rc "
                            "REMOVE GSI1PK, GSI1SK"
                        ),
                        "ConditionExpression": "#s = :pending",
                        "ExpressionAttributeNames": {"#s": "status"},
                        "ExpressionAttributeValues": {
                            ":paid": {"S": "PAID"},
                            ":pending": {"S": "PENDING"},
                            ":at": paid_at,
                            ":tx": {"S": stored.payment.transaction_id},
                            ":rc": {"S": receipt.id},
                        },
                    }
                }
            )
        for application in settlement.applications:
            # La condición sobre lo pagado detecta otra escritura desde que se leyó.
            if application.from_reserved:
                update = "SET paidCents = paidCents + :c, reservedCents = reservedCents - :c"
                condition = "#s = :open AND paidCents = :before AND reservedCents >= :c"
            else:
                update = "SET paidCents = paidCents + :c, availableCents = availableCents - :c"
                condition = "#s = :open AND paidCents = :before AND availableCents >= :c"
            values: dict[str, Any] = {
                ":c": {"N": str(application.cents)},
                ":before": {"N": str(application.paid_before)},
                ":open": {"S": "OPEN"},
            }
            if application.completes:
                update += ", #s = :paid, closedAt = :at, GSI1SK = :closed"
                values |= {
                    ":paid": {"S": "PAID"},
                    ":at": paid_at,
                    ":closed": {"S": _closed_debt_key(application.debt_id, settlement.paid_at)},
                }
            ops.append(
                {
                    "Update": {
                        "TableName": self._table,
                        "Key": {"PK": key, "SK": {"S": f"DEBT#{application.debt_id}"}},
                        "UpdateExpression": update,
                        "ConditionExpression": condition,
                        "ExpressionAttributeNames": {"#s": "status"},
                        "ExpressionAttributeValues": values,
                    }
                }
            )
        # El saldo no debe haber cambiado: el comprobante dice cuánto queda debiendo.
        ops.append(
            {
                "Update": {
                    "TableName": self._table,
                    "Key": {"PK": key, "SK": {"S": f"CUST#{charge.customer_id}"}},
                    "UpdateExpression": _customer_settle_update(settlement),
                    "ConditionExpression": "balanceCents = :before",
                    "ExpressionAttributeValues": {
                        ":paid": {"N": str(-amount)},
                        ":before": {"N": str(settlement.balance_before)},
                        ":last": {"N": str(receipt.issued_at)},
                        **(
                            {":oldest": {"N": str(settlement.oldest_open_after)}}
                            if settlement.moves_oldest and settlement.oldest_open_after is not None
                            else {}
                        ),
                    },
                }
            }
        )
        ops.append(
            {
                "Put": {
                    "TableName": self._table,
                    "Item": receipt_item(key, receipt),
                    "ConditionExpression": _NOT_EXISTS,
                }
            }
        )
        ops.append(
            {
                "Put": {
                    "TableName": self._table,
                    "Item": folio_item(key, receipt),
                    "ConditionExpression": _NOT_EXISTS,
                }
            }
        )
        ops.append(
            {
                "Put": {
                    "TableName": self._table,
                    "Item": {
                        "PK": key,
                        "SK": {"S": event_sort_key(received_at, stored.payment.transaction_id)},
                        "entity": {"S": "CounterEvent"},
                        "type": {"S": counter_event_type(settlement)},
                        "customerName": {"S": settlement.customer_name},
                        "chargeId": {"S": charge.id},
                        "receiptId": {"S": receipt.id},
                        "origin": {"S": receipt.origin.value},
                        "partial": {"BOOL": receipt.kind is ChargeKind.PARTIAL},
                        "demo": {"BOOL": receipt.demo},
                        "amountCents": {"N": str(amount)},
                        "createdAt": {"N": str(received_at)},
                        TTL_ATTRIBUTE: {"N": str(received_at + EVENT_RETENTION_SECONDS)},
                    },
                }
            }
        )
        return ops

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

    def _held_event_put(
        self, store_id: str, subject: str, received_at: int, amount_cents: int
    ) -> dict[str, Any]:
        """Aviso de mostrador de un caso «Por revisar»: sin cliente, porque no se aplicó."""
        return {
            "TableName": self._table,
            "Item": {
                "PK": {"S": f"STORE#{store_id}"},
                "SK": {"S": event_sort_key(received_at, f"REV-{subject}")},
                "entity": {"S": "CounterEvent"},
                "type": {"S": PAYMENT_HELD_EVENT},
                "amountCents": {"N": str(amount_cents)},
                "createdAt": {"N": str(received_at)},
                TTL_ATTRIBUTE: {"N": str(received_at + EVENT_RETENTION_SECONDS)},
            },
        }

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
            # Índice de casos abiertos: se cuenta sin leer la bandeja completa.
            "GSI1PK": {"S": OPEN_EXCEPTIONS_INDEX_KEY},
            "GSI1SK": {"S": f"{moment}#{subject}"},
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
        # Para el corte del dueño: si saldó un cobro y de quién, o por qué no.
        item["settled"] = {"BOOL": stored.settlement is not None}
        if stored.settlement:
            item["paidAt"] = {"N": str(stored.settlement.paid_at)}
            item["receiptId"] = {"S": stored.settlement.receipt.id}
            item["folio"] = {"S": stored.settlement.receipt.folio}
            item["chargeId"] = {"S": stored.settlement.charge.id}
            item["customerId"] = {"S": stored.settlement.charge.customer_id}
            if stored.settlement.customer_name:
                item["customerName"] = {"S": stored.settlement.customer_name}
        elif stored.exception:
            item["exceptionReason"] = {"S": stored.exception.reason.value}
        return {"TableName": self._table, "Item": item, "ConditionExpression": _NOT_EXISTS}


def exception_id_of(sort_key: str) -> str:
    """La llave trae fecha y sujeto con `#` y `:`; el id público es su base64 para URL."""
    raw = sort_key.removeprefix("EXC#").encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def exception_sort_key(exception_id: str) -> str | None:
    if not exception_id or len(exception_id) > 400:
        return None
    try:
        padded = exception_id + "=" * (-len(exception_id) % 4)
        raw = base64.b64decode(padded, altchars=b"-_", validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError, ValueError):
        return None
    return f"EXC#{raw}" if raw else None


def _customer_settle_update(settlement: Settlement) -> str:
    """Baja el saldo; si el pago salda su cobro, suelta lo apartado y, cuando el
    cobro lo creó el cliente desde Mi cuenta, le deja libre para crear otro."""
    add = "ADD balanceCents :paid"
    sets = ["lastPaidAt = :last"]
    removes = []
    if settlement.settles_charge:
        add += ", reservedCents :paid"
        if settlement.charge.origin is ChargeOrigin.CUSTOMER:
            removes.append("customerChargeId")
    # El saldo es condición de esta escritura: nadie anotó ni cerró otra nota desde
    # que se leyó, así que la fecha de la más vieja que queda es la calculada.
    if settlement.moves_oldest:
        if settlement.oldest_open_after is None:
            removes.append("oldestOpenDebtAt")
        else:
            sets.append("oldestOpenDebtAt = :oldest")
    update = f"{add} SET {', '.join(sets)}"
    return update + (f" REMOVE {', '.join(removes)}" if removes else "")


def _closed_debt_key(debt_id: str, closed_at: int) -> str:
    """Llave del índice 1 de una nota cerrada. La misma forma que usa la libreta."""
    moment = datetime.fromtimestamp(closed_at, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return f"DEBTX#{moment}#{debt_id}"


def _cancellation_codes(error: ClientError) -> list[str]:
    if error.response.get("Error", {}).get("Code") != "TransactionCanceledException":
        return []
    reasons = error.response.get("CancellationReasons") or []
    return [str(reason.get("Code", "None")) for reason in reasons]
