"""La libreta en la tabla única de DynamoDB: clientes, deudas, cobros y avisos.

Todo vive bajo `STORE#<storeId>`. Los cambios que tocan más de un registro van
en una transacción con condiciones, de modo que nada cambia de estado dos veces.
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from boto3.dynamodb.types import TypeDeserializer
from botocore.exceptions import ClientError

from fiado.application.ports import (
    DEBT_DISPUTED_EVENT,
    CounterEvent,
    ExceptionRecord,
    ExceptionStatus,
    IdempotencyKeyUsed,
    OutsideClosure,
    PaymentSource,
    ReceiptPage,
)
from fiado.domain.charges import (
    Allocation,
    Charge,
    ChargeKind,
    ChargeOrigin,
    ChargeStatus,
    CustomerChargePending,
)
from fiado.domain.customers import Customer
from fiado.domain.debts import (
    Debt,
    DebtStatus,
    DisputeReason,
    DisputeResolution,
    ForgiveReason,
    oldest_open_at,
)
from fiado.domain.errors import Conflict, CreditLimitExceeded, NotFound
from fiado.domain.ids import id_floor
from fiado.domain.payday import (
    PAYRUN_RETENTION_DAYS,
    Payday,
    PayRun,
    RunResult,
    decode_payday,
)
from fiado.domain.payments import Channel, PaymentNotification
from fiado.domain.receipts import Receipt
from fiado.domain.settings import StoreSettings
from fiado.infrastructure.dynamodb_payment_inbox import (
    EVENT_RETENTION_SECONDS,
    OPEN_EXCEPTIONS_INDEX_KEY,
    TTL_ATTRIBUTE,
    _cancellation_codes,
    exception_id_of,
    exception_sort_key,
)
from fiado.infrastructure.dynamodb_receipts import (
    FOLIO_PREFIX,
    RECEIPT_PREFIX,
    receipt_from_item,
    receipt_range,
    receipt_sort_key,
)
from fiado.infrastructure.event_keys import event_sort_key

IDEMPOTENCY_RETENTION_SECONDS = 24 * 60 * 60
CLOSED_DEBTS_PAGE = 50
"""Notas cerradas que muestra el historial de un cliente, de la más reciente hacia atrás."""
PENDING_INDEX_KEY = "PENDING"
PAYDAY_INDEX_KEY = "PAYDAY"
"""Partición del índice 1 con los clientes que tienen día de pago, por fecha."""
CUSTOMER_CHARGE_ATTRIBUTE = "customerChargeId"
"""Partición del índice 1 con los cobros pendientes, ordenados por vigencia."""
OPEN_DEBT_PREFIX = "DEBT#"
CLOSED_DEBT_PREFIX = "DEBTX#"
SETTINGS_KEY = "SETTINGS"
_BATCH_GET_SIZE = 100
# Motivos por los que una transacción no se escribió y vale volver a leer: una
# condición que ya no se cumple u otra transacción tocando los mismos registros.
_RETRYABLE_CODES = frozenset({"ConditionalCheckFailed", "TransactionConflict", "None"})
OLDEST_ATTRIBUTE = "oldestOpenDebtAt"
CREDIT_LIMIT_ATTRIBUTE = "creditLimitCents"
_ADD_DEBT_ROUNDS = 4
OUTSIDE_CLOSURE_PREFIX = "CLOSEOUT#"
_NOT_EXISTS = "attribute_not_exists(PK)"
_EXISTS = "attribute_exists(PK)"
_STATUS = {"#s": "status"}
_IN_DISPUTE = "attribute_exists(disputedAt) AND attribute_not_exists(disputeResolvedAt)"
_NOT_IN_DISPUTE = "(attribute_not_exists(disputedAt) OR attribute_exists(disputeResolvedAt))"
_deserializer = TypeDeserializer()


def _s(value: str) -> dict[str, str]:
    return {"S": value}


def _n(value: int) -> dict[str, str]:
    return {"N": str(value)}


def _plain(item: dict[str, Any]) -> dict[str, Any]:
    return {name: _deserializer.deserialize(value) for name, value in item.items()}


def _iso(moment: int) -> str:
    return datetime.fromtimestamp(moment, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class DynamoDbLedger:
    def __init__(self, *, client: Any, table_name: str, store_id: str) -> None:
        self._client = client
        self._table = table_name
        self._pk = _s(f"STORE#{store_id}")

    # --- Clientes ----------------------------------------------------------------

    def add_customer(self, customer: Customer) -> None:
        self._client.put_item(
            TableName=self._table,
            Item={
                "PK": self._pk,
                "SK": _s(f"CUST#{customer.id}"),
                "entity": _s("Customer"),
                "customerId": _s(customer.id),
                "name": _s(customer.name),
                "phone": _s(customer.phone),
                "consentAt": _n(customer.consent_at),
                "createdAt": _n(customer.created_at),
                "balanceCents": _n(customer.balance_cents),
                "reservedCents": _n(customer.reserved_cents),
            },
            ConditionExpression=_NOT_EXISTS,
        )

    def get_customer(self, customer_id: str) -> Customer | None:
        item = self._get(f"CUST#{customer_id}")
        return _customer(item) if item else None

    # --- Enlace de Mi cuenta -------------------------------------------------------

    def rotate_link(self, customer_id: str, *, at: int) -> Customer:
        return self._update_customer(
            customer_id,
            "SET linkVersion = if_not_exists(linkVersion, :one) + :one, linkSharedAt = :at",
            {":one": _n(1), ":at": _n(at)},
        )

    def set_link_enabled(self, customer_id: str, enabled: bool) -> Customer:
        return self._update_customer(
            customer_id, "SET linkEnabled = :enabled", {":enabled": {"BOOL": enabled}}
        )

    def mark_link_shared(self, customer_id: str, *, at: int) -> None:
        self._update_customer(customer_id, "SET linkSharedAt = :at", {":at": _n(at)})

    def mark_link_seen(self, customer_id: str, *, day: str) -> None:
        try:
            self._client.update_item(
                TableName=self._table,
                Key={"PK": self._pk, "SK": _s(f"CUST#{customer_id}")},
                UpdateExpression="SET linkLastSeenDay = :day",
                ConditionExpression=(
                    f"{_EXISTS} AND (attribute_not_exists(linkLastSeenDay) "
                    "OR linkLastSeenDay < :day)"
                ),
                ExpressionAttributeValues={":day": _s(day)},
            )
        except ClientError as error:
            # Otra apertura del mismo día ya lo escribió.
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise

    def _update_customer(
        self, customer_id: str, expression: str, values: dict[str, Any]
    ) -> Customer:
        try:
            response = self._client.update_item(
                TableName=self._table,
                Key={"PK": self._pk, "SK": _s(f"CUST#{customer_id}")},
                UpdateExpression=expression,
                ConditionExpression=_EXISTS,
                ExpressionAttributeValues=values,
                ReturnValues="ALL_NEW",
            )
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND") from None
        return _customer(_plain(response["Attributes"]))

    # --- Día de pago -----------------------------------------------------------------

    def set_payday(
        self,
        customer_id: str,
        *,
        payday: Payday | None,
        next_due_date: str | None,
        by: str,
        at: int,
        auto_push: bool,
        consent_by: str | None,
    ) -> Customer:
        values: dict[str, Any] = {":by": _s(by), ":at": _n(at), ":auto": {"BOOL": auto_push}}
        sets = ["paydaySetBy = :by", "paydaySetAt = :at", "autoPush = :auto"]
        removes: list[str] = []
        if payday is None or next_due_date is None:
            removes += ["payday", "nextDueDate", "GSI1PK", "GSI1SK"]
        else:
            sets += ["payday = :payday", "nextDueDate = :due", "GSI1PK = :index", "GSI1SK = :sort"]
            values |= {
                ":payday": _s(payday.encode()),
                ":due": _s(next_due_date),
                ":index": _s(PAYDAY_INDEX_KEY),
                ":sort": _s(f"{next_due_date}#{customer_id}"),
            }
        if consent_by:
            sets += ["autoPushConsentAt = :at", "autoPushConsentBy = :consent"]
            values[":consent"] = _s(consent_by)
        expression = "SET " + ", ".join(sets)
        if removes:
            expression += " REMOVE " + ", ".join(removes)
        return self._update_customer(customer_id, expression, values)

    def advance_payday(self, customer_id: str, *, from_date: str, to_date: str) -> None:
        try:
            self._client.update_item(
                TableName=self._table,
                Key={"PK": self._pk, "SK": _s(f"CUST#{customer_id}")},
                UpdateExpression="SET nextDueDate = :to, GSI1SK = :sort",
                ConditionExpression="nextDueDate = :from",
                ExpressionAttributeValues={
                    ":to": _s(to_date),
                    ":from": _s(from_date),
                    ":sort": _s(f"{to_date}#{customer_id}"),
                },
            )
        except ClientError as error:
            # Otra ejecución ya la movió, o el cliente cambió su día de pago.
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise

    def list_paydays(self, *, until: str, limit: int | None = None) -> Sequence[Customer]:
        # El índice solo dice a quién le toca; cada cliente se lee después, en consistente.
        found = self._query_all(
            limit=limit,
            IndexName="GSI1",
            KeyConditionExpression="GSI1PK = :pk AND GSI1SK <= :until",
            FilterExpression="PK = :store",
            ExpressionAttributeValues={
                ":pk": _s(PAYDAY_INDEX_KEY),
                ":until": _s(f"{until}#\uffff"),
                ":store": self._pk,
            },
        )
        items = self._batch_get([item["SK"] for item in found])
        customers = [_customer(item) for item in items]
        due = [c for c in customers if c.next_due_date and c.next_due_date <= until]
        return sorted(due, key=lambda c: (c.next_due_date or "", c.id))

    def get_pay_run(self, customer_id: str, due_date: str) -> PayRun | None:
        item = self._get(f"PAYRUN#{due_date}#{customer_id}")
        if not item:
            return None
        return PayRun(
            customer_id=customer_id,
            due_date=due_date,
            attempts=int(item.get("attempts", 0)),
            last_charge_id=item.get("lastChargeId"),
            result=RunResult(item["result"]) if item.get("result") else None,
            updated_at=int(item["updatedAt"]) if "updatedAt" in item else None,
        )

    def _update_pay_run(
        self,
        customer_id: str,
        due_date: str,
        expression: str,
        values: dict[str, Any],
        *,
        at: int,
        condition: str | None = None,
        names: dict[str, str] | None = None,
    ) -> None:
        request: dict[str, Any] = {
            "TableName": self._table,
            "Key": {"PK": self._pk, "SK": _s(f"PAYRUN#{due_date}#{customer_id}")},
            "UpdateExpression": (
                f"{expression}, entity = :entity, customerId = :customer, dueDate = :due, "
                f"updatedAt = :at, {TTL_ATTRIBUTE} = :ttl"
            ),
            "ExpressionAttributeValues": values
            | {
                ":entity": _s("PayRun"),
                ":customer": _s(customer_id),
                ":due": _s(due_date),
                ":at": _n(at),
                ":ttl": _n(at + PAYRUN_RETENTION_DAYS * 24 * 60 * 60),
            },
        }
        if condition:
            request["ConditionExpression"] = condition
        if names:
            request["ExpressionAttributeNames"] = names
        self._client.update_item(**request)

    def claim_auto_attempt(
        self, customer_id: str, due_date: str, *, attempts_before: int, at: int
    ) -> None:
        try:
            self._update_pay_run(
                customer_id,
                due_date,
                "SET attempts = :next",
                {":next": _n(attempts_before + 1), ":before": _n(attempts_before)},
                at=at,
                condition=(
                    "attempts = :before"
                    if attempts_before
                    else "attribute_not_exists(attempts) OR attempts = :before"
                ),
            )
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            raise Conflict("Otra ejecución ya contó ese intento.", "ATTEMPT_TAKEN") from None

    def release_auto_attempt(self, customer_id: str, due_date: str, *, at: int) -> None:
        try:
            self._update_pay_run(
                customer_id,
                due_date,
                "SET attempts = attempts - :one",
                {":one": _n(1), ":zero": _n(0)},
                at=at,
                condition="attempts > :zero",
            )
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise

    def record_pay_run(
        self,
        customer_id: str,
        due_date: str,
        *,
        charge_id: str | None,
        result: RunResult | None,
        at: int,
    ) -> None:
        sets, values, names = [], {}, {}
        if charge_id:
            sets.append("lastChargeId = :charge")
            values[":charge"] = _s(charge_id)
        if result:
            sets.append("#r = :result")
            values[":result"] = _s(result.value)
            names["#r"] = "result"
        if not sets:
            return
        self._update_pay_run(
            customer_id, due_date, "SET " + ", ".join(sets), values, at=at, names=names or None
        )

    # --- Límites de llamadas ---------------------------------------------------------

    def count_hit(self, subject: str, action: str, *, window_start: int, expires_at: int) -> int:
        response = self._client.update_item(
            TableName=self._table,
            Key={"PK": self._pk, "SK": _s(f"RATE#{subject}#{action}#{window_start}")},
            UpdateExpression="ADD hits :one SET entity = :entity, expiresAt = :expires",
            ExpressionAttributeValues={
                ":one": _n(1),
                ":entity": _s("RateCounter"),
                ":expires": _n(expires_at),
            },
            ReturnValues="UPDATED_NEW",
        )
        return int(response["Attributes"]["hits"]["N"])

    # --- Configuración ---------------------------------------------------------------

    def get_settings(self, defaults: StoreSettings) -> StoreSettings:
        item = self._get(SETTINGS_KEY)
        if not item:
            return defaults
        return replace(
            defaults,
            public_account_enabled=bool(
                item.get("publicAccountEnabled", defaults.public_account_enabled)
            ),
            min_partial_cents=int(item.get("minPartialCents", defaults.min_partial_cents)),
            link_idle_days=int(item.get("linkIdleDays", defaults.link_idle_days)),
            payday_hour=int(item.get("paydayHour", defaults.payday_hour)),
            payday_retry_hour=int(item.get("paydayRetryHour", defaults.payday_retry_hour)),
            payday_push_validity_seconds=int(
                item.get("paydayPushValiditySeconds", defaults.payday_push_validity_seconds)
            ),
            payment_link_enabled=bool(
                item.get("paymentLinkEnabled", defaults.payment_link_enabled)
            ),
            credit_limits_enabled=bool(
                item.get("creditLimitsEnabled", defaults.credit_limits_enabled)
            ),
        )

    def put_settings(self, settings: StoreSettings) -> None:
        self._client.put_item(
            TableName=self._table,
            Item={
                "PK": self._pk,
                "SK": _s(SETTINGS_KEY),
                "entity": _s("Settings"),
                "publicAccountEnabled": {"BOOL": settings.public_account_enabled},
                "minPartialCents": _n(settings.min_partial_cents),
                "linkIdleDays": _n(settings.link_idle_days),
                "paydayHour": _n(settings.payday_hour),
                "paydayRetryHour": _n(settings.payday_retry_hour),
                "paydayPushValiditySeconds": _n(settings.payday_push_validity_seconds),
                "paymentLinkEnabled": {"BOOL": settings.payment_link_enabled},
                "creditLimitsEnabled": {"BOOL": settings.credit_limits_enabled},
            },
        )

    def list_customers(self) -> Sequence[Customer]:
        return [_customer(item) for item in self._query_prefix("CUST#")]

    # --- Deudas ------------------------------------------------------------------

    def add_debt(self, debt: Debt, *, enforce_credit_limit: bool = True) -> None:
        item = {
            "PK": self._pk,
            "SK": _s(f"DEBT#{debt.id}"),
            "GSI1PK": _s(f"CUST#{debt.customer_id}"),
            "GSI1SK": _s(f"{OPEN_DEBT_PREFIX}{_iso(debt.created_at)}#{debt.id}"),
            "entity": _s("Debt"),
            "debtId": _s(debt.id),
            "customerId": _s(debt.customer_id),
            "concept": _s(debt.concept),
            "amountCents": _n(debt.amount_cents),
            "paidCents": _n(0),
            "reservedCents": _n(0),
            # Lo que aún puede apartar un cobro. Es la condición de "apartar".
            "availableCents": _n(debt.amount_cents),
            "status": _s(debt.status.value),
            "createdBy": _s(debt.created_by),
            "createdAt": _n(debt.created_at),
        }
        if debt.created_by_label:
            item["createdByLabel"] = _s(debt.created_by_label)
        # Cada vuelta lee al cliente y escribe con lo leído como condición. Si otra
        # escritura lo cambió en ese instante, la siguiente vuelta lee de nuevo y
        # decide con el saldo real: o cabe, o ya pasó el límite.
        for _ in range(_ADD_DEBT_ROUNDS):
            customer = self.get_customer(debt.customer_id)
            if customer is None:
                raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
            limit = customer.credit_limit_cents if enforce_credit_limit else None
            if limit is not None and customer.balance_cents + debt.amount_cents > limit:
                raise CreditLimitExceeded(available_cents=customer.credit_available_cents or 0)
            # La nota nueva es la más vieja solo si el cliente no tenía otra abierta
            # (o si el reloj va atrás, en pruebas). Se intenta primero lo que dice la
            # lectura; si otra escritura lo cambió en ese instante, lo contrario.
            oldest = customer.oldest_open_debt_at
            becomes_oldest = oldest is None or debt.created_at < oldest
            for as_oldest in (becomes_oldest, not becomes_oldest):
                try:
                    self._transact(
                        {
                            "Put": {
                                "TableName": self._table,
                                "Item": item,
                                "ConditionExpression": _NOT_EXISTS,
                            }
                        },
                        self._customer_update(
                            debt.customer_id,
                            balance=debt.amount_cents,
                            credit_limit=limit,
                            no_credit_limit=enforce_credit_limit and limit is None,
                            **(
                                {"oldest_if_older": debt.created_at}
                                if as_oldest
                                else {"oldest_not_after": debt.created_at}
                            ),
                        ),
                    )
                    return
                except Conflict:
                    continue
        raise Conflict("El estado cambió. Vuelve a intentarlo.")

    def set_credit_limit(self, customer_id: str, limit_cents: int | None) -> Customer:
        if limit_cents is None:
            try:
                response = self._client.update_item(
                    TableName=self._table,
                    Key={"PK": self._pk, "SK": _s(f"CUST#{customer_id}")},
                    UpdateExpression=f"REMOVE {CREDIT_LIMIT_ATTRIBUTE}",
                    ConditionExpression=_EXISTS,
                    ReturnValues="ALL_NEW",
                )
            except ClientError as error:
                if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                    raise
                raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND") from None
            return _customer(_plain(response["Attributes"]))
        return self._update_customer(
            customer_id, f"SET {CREDIT_LIMIT_ATTRIBUTE} = :limit", {":limit": _n(limit_cents)}
        )

    def get_debt(self, debt_id: str) -> Debt | None:
        item = self._get(f"DEBT#{debt_id}")
        return _debt(item) if item else None

    def list_open_debts(self, customer_id: str) -> Sequence[Debt]:
        # El índice dice cuáles son; cada nota se lee después de forma
        # consistente, porque de su disponible depende lo que se aparta.
        keys = self._customer_index(customer_id, OPEN_DEBT_PREFIX, forward=True)
        debts = [_debt(item) for item in self._batch_get([item["SK"] for item in keys])]
        open_debts = [debt for debt in debts if debt.counts_in_balance]
        return sorted(open_debts, key=lambda debt: (debt.created_at, debt.id))

    def list_customer_debts(self, customer_id: str) -> Sequence[Debt]:
        closed = self._customer_index(
            customer_id, CLOSED_DEBT_PREFIX, forward=False, limit=CLOSED_DEBTS_PAGE
        )
        debts = [*self.list_open_debts(customer_id), *(_debt(item) for item in closed)]
        return sorted(debts, key=lambda debt: (debt.created_at, debt.id), reverse=True)

    def cancel_debt(self, debt: Debt, *, at: int, by: str | None = None) -> None:
        update, condition, values, customer = self._closing_dispute(
            debt, DisputeResolution.CANCELLED, by=by, at=at
        )
        self._transact(
            self._debt_update(
                debt.id,
                "SET #s = :to, closedAt = :at, availableCents = :zero, GSI1SK = :closed" + update,
                "#s = :from AND paidCents = :zero AND reservedCents = :zero AND " + condition,
                {
                    ":to": _s("CANCELLED"),
                    ":from": _s("OPEN"),
                    ":at": _n(at),
                    ":zero": _n(0),
                    ":closed": _s(closed_debt_index_key(debt.id, at)),
                    **values,
                },
            ),
            self._customer_update(
                debt.customer_id,
                balance=-debt.amount_cents,
                **customer,
                **self._oldest_after_closing(debt),
            ),
            conflict=Conflict("La nota ya tiene un pago o un cobro en curso.", "DEBT_NOT_OPEN"),
        )

    def forgive_debt(
        self,
        debt: Debt,
        *,
        by: str,
        at: int,
        reason: ForgiveReason = ForgiveReason.FORGIVEN,
        by_label: str | None = None,
    ) -> None:
        forgiven = debt.remaining_cents
        outside = []
        if reason is ForgiveReason.SETTLED_OUTSIDE:
            # El cierre por fuera deja su renglón con fecha en la llave: el tablero
            # suma lo cerrado así por rango, sin recorrer notas.
            closure: dict[str, Any] = {
                "PK": self._pk,
                "SK": _s(f"{OUTSIDE_CLOSURE_PREFIX}{_iso(at)}#{debt.id}"),
                "entity": _s("OutsideClosure"),
                "debtId": _s(debt.id),
                "customerId": _s(debt.customer_id),
                "cents": _n(forgiven),
                "closedAt": _n(at),
                "by": _s(by),
            }
            if by_label:
                closure["byLabel"] = _s(by_label)
            outside.append(
                {
                    "Put": {
                        "TableName": self._table,
                        "Item": closure,
                        "ConditionExpression": _NOT_EXISTS,
                    }
                }
            )
        update, condition, values, customer = self._closing_dispute(
            debt, DisputeResolution(reason.value), by=by, at=at
        )
        self._transact(
            self._debt_update(
                debt.id,
                "SET #s = :to, closedAt = :at, forgivenCents = :forgiven, forgivenBy = :by, "
                "forgiveReason = :reason, availableCents = :zero, GSI1SK = :closed" + update,
                "#s = :from AND paidCents = :paid AND reservedCents = :zero AND " + condition,
                {
                    ":to": _s("FORGIVEN"),
                    ":from": _s("OPEN"),
                    ":at": _n(at),
                    ":forgiven": _n(forgiven),
                    ":by": _s(by),
                    ":reason": _s(reason.value),
                    ":paid": _n(debt.paid_cents),
                    ":zero": _n(0),
                    ":closed": _s(closed_debt_index_key(debt.id, at)),
                    **values,
                },
            ),
            self._customer_update(
                debt.customer_id,
                balance=-forgiven,
                **customer,
                **self._oldest_after_closing(debt),
            ),
            *outside,
            conflict=Conflict(
                "La nota cambió o tiene un cobro en curso. Vuelve a intentarlo.", "DEBT_CHANGED"
            ),
        )

    # --- Notas en duda -----------------------------------------------------------

    def dispute_debt(
        self, debt: Debt, *, reason: DisputeReason, at: int, customer_name: str
    ) -> None:
        remaining = debt.remaining_cents
        self._transact(
            self._debt_update(
                debt.id,
                # Sin disponible, ninguna escritura que aparta puede tomar esta nota.
                "SET disputedAt = :at, disputeReason = :reason, availableCents = :zero",
                "#s = :open AND reservedCents = :zero AND paidCents = :paid AND "
                "attribute_not_exists(disputedAt) AND attribute_not_exists(disputeResolvedAt)",
                {
                    ":open": _s("OPEN"),
                    ":at": _n(at),
                    ":reason": _s(reason.value),
                    ":paid": _n(debt.paid_cents),
                    ":zero": _n(0),
                },
            ),
            self._customer_update(debt.customer_id, disputed=remaining, disputed_count=1),
            {
                "Put": {
                    "TableName": self._table,
                    "Item": {
                        "PK": self._pk,
                        "SK": _s(event_sort_key(at, f"DUDA-{debt.id}")),
                        "entity": _s("CounterEvent"),
                        "type": _s(DEBT_DISPUTED_EVENT),
                        "customerName": _s(customer_name),
                        "customerId": _s(debt.customer_id),
                        "debtId": _s(debt.id),
                        "chargeId": _s(""),
                        "amountCents": _n(remaining),
                        "createdAt": _n(at),
                        TTL_ATTRIBUTE: _n(at + EVENT_RETENTION_SECONDS),
                    },
                }
            },
            conflict=Conflict(
                "La nota cambió o tiene un cobro en curso. Vuelve a intentarlo.", "DEBT_CHANGED"
            ),
        )

    def withdraw_dispute(self, debt: Debt) -> None:
        remaining = debt.remaining_cents
        self._transact(
            self._debt_update(
                debt.id,
                "SET availableCents = :remaining REMOVE disputedAt, disputeReason",
                f"#s = :open AND paidCents = :paid AND {_IN_DISPUTE}",
                {":open": _s("OPEN"), ":paid": _n(debt.paid_cents), ":remaining": _n(remaining)},
            ),
            self._customer_update(debt.customer_id, disputed=-remaining, disputed_count=-1),
            conflict=Conflict("Esta nota ya no está en duda.", "DEBT_NOT_DISPUTED"),
        )

    def keep_disputed_debt(self, debt: Debt, *, by: str, at: int) -> None:
        remaining = debt.remaining_cents
        self._transact(
            self._debt_update(
                debt.id,
                "SET availableCents = :remaining, disputeResolvedAt = :at, "
                "disputeResolution = :how, disputeResolvedBy = :by",
                f"#s = :open AND paidCents = :paid AND {_IN_DISPUTE}",
                {
                    ":open": _s("OPEN"),
                    ":paid": _n(debt.paid_cents),
                    ":remaining": _n(remaining),
                    ":at": _n(at),
                    ":how": _s(DisputeResolution.KEPT.value),
                    ":by": _s(by),
                },
            ),
            self._customer_update(debt.customer_id, disputed=-remaining, disputed_count=-1),
            conflict=Conflict("Esta nota ya no está en duda.", "DEBT_NOT_DISPUTED"),
        )

    def _oldest_after_closing(self, debt: Debt) -> dict[str, Any]:
        """Lo que cerrar esta nota le hace a la fecha de la más vieja del cliente.

        La escritura lleva como condición el saldo leído: si otra nota se anotó o
        se cerró entre la lectura y la transacción, falla y se reintenta. Solo
        hay que leer las demás notas cuando la que se cierra es la más vieja.
        """
        customer = self.get_customer(debt.customer_id)
        if customer is None:
            return {}
        changes: dict[str, Any] = {"expect_balance": customer.balance_cents}
        oldest = customer.oldest_open_debt_at
        if oldest is None or debt.created_at <= oldest:
            rest = oldest_open_at(self.list_open_debts(debt.customer_id), {debt.id})
            changes |= {"clear_oldest": True} if rest is None else {"set_oldest": rest}
        return changes

    @staticmethod
    def _closing_dispute(
        debt: Debt, resolution: DisputeResolution, *, by: str | None, at: int
    ) -> tuple[str, str, dict[str, Any], dict[str, int]]:
        """Lo que cerrar una nota le agrega a su transacción si estaba en duda:
        qué guarda, qué exige, y cuánto baja lo que el cliente tiene en duda.

        La condición fija el estado de la duda tal como se leyó: si cambió en
        ese instante, la transacción no se escribe y el saldo en duda no se descuadra.
        """
        if not debt.in_dispute:
            return "", _NOT_IN_DISPUTE, {}, {}
        update = ", disputeResolvedAt = :at, disputeResolution = :how"
        values: dict[str, Any] = {":how": _s(resolution.value)}
        if by:
            update += ", disputeResolvedBy = :resolver"
            values[":resolver"] = _s(by)
        return (
            update,
            _IN_DISPUTE,
            values,
            {"disputed": -debt.remaining_cents, "disputed_count": -1},
        )

    # --- Cobros ------------------------------------------------------------------

    def reserve_charge(self, charge: Charge, *, idempotency_key: str | None) -> None:
        item: dict[str, Any] = {
            "PK": self._pk,
            "SK": _s(f"CHARGE#{charge.id}"),
            "entity": _s("Charge"),
            "chargeId": _s(charge.id),
            "customerId": _s(charge.customer_id),
            "allocations": {
                "L": [
                    {"M": {"debtId": _s(a.debt_id), "cents": _n(a.cents)}}
                    for a in charge.allocations
                ]
            },
            "amountCents": _n(charge.amount_cents),
            "origin": _s(charge.origin.value),
            "kind": _s(charge.kind.value),
            "truncated": {"BOOL": charge.truncated},
            # Índice de pendientes: solo mientras el cobro está PENDING.
            "GSI1PK": _s(PENDING_INDEX_KEY),
            "GSI1SK": _s(f"{charge.valid_until:010d}#{charge.id}"),
            "channel": _s(charge.channel.value),
            "status": _s(charge.status.value),
            "createdBy": _s(charge.created_by),
            "createdAt": _n(charge.created_at),
            "validUntil": _n(charge.valid_until),  # vigencia; no es el TTL
        }
        if charge.created_by_label:
            item["createdByLabel"] = _s(charge.created_by_label)
        ops = []
        if idempotency_key:
            ops.append(
                {
                    "Put": {
                        "TableName": self._table,
                        "Item": {
                            "PK": self._pk,
                            "SK": _s(f"IDEM#{idempotency_key}"),
                            "entity": _s("IdempotencyKey"),
                            "chargeId": _s(charge.id),
                            TTL_ATTRIBUTE: _n(charge.created_at + IDEMPOTENCY_RETENTION_SECONDS),
                        },
                        "ConditionExpression": _NOT_EXISTS,
                    }
                }
            )
        ops.append(
            {"Put": {"TableName": self._table, "Item": item, "ConditionExpression": _NOT_EXISTS}}
        )
        ops += [
            self._debt_update(
                allocation.debt_id,
                "SET reservedCents = reservedCents + :c, availableCents = availableCents - :c",
                "#s = :open AND availableCents >= :c",
                {":open": _s("OPEN"), ":c": _n(allocation.cents)},
            )
            for allocation in charge.allocations
        ]
        own = charge.origin is ChargeOrigin.CUSTOMER
        ops.append(
            self._customer_update(
                charge.customer_id,
                reserved=charge.amount_cents,
                own_charge=charge.id if own else None,
            )
        )
        try:
            self._client.transact_write_items(TransactItems=ops)
        except ClientError as error:
            codes = _cancellation_codes(error)
            if not codes or any(code not in _RETRYABLE_CODES for code in codes):
                raise
            if idempotency_key and codes[0] == "ConditionalCheckFailed":
                used = self.find_charge_by_idempotency_key(idempotency_key)
                if used:
                    raise IdempotencyKeyUsed(used) from None
            if own and codes[-1] == "ConditionalCheckFailed":
                # El cliente ya tiene un cobro suyo en curso (o dejó de existir).
                raise CustomerChargePending() from None
            raise Conflict(
                "Una de las notas ya no tiene esa cantidad disponible.", "DEBT_NOT_AVAILABLE"
            ) from None

    def find_charge_by_idempotency_key(self, key: str) -> str | None:
        item = self._get(f"IDEM#{key}")
        return item["chargeId"] if item else None

    def attach_reference(self, charge: Charge) -> None:
        if not charge.pey_reference:
            raise ValueError("El cobro no tiene referencia de pey")
        names = {"#ref": "peyReference", "#gsi": "GSI2PK"}
        values = {":ref": _s(charge.pey_reference), ":gsi": _s(f"PEYREF#{charge.pey_reference}")}
        sets = ["#ref = :ref", "#gsi = :gsi"]
        for attribute, value in (("qrString", charge.qr_string), ("linkUrl", charge.link_url)):
            if value:
                sets.append(f"{attribute} = :{attribute}")
                values[f":{attribute}"] = _s(value)
        self._client.update_item(
            TableName=self._table,
            Key={"PK": self._pk, "SK": _s(f"CHARGE#{charge.id}")},
            UpdateExpression="SET " + ", ".join(sets),
            ConditionExpression=_EXISTS,
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
        )

    def close_charge(self, charge: Charge, status: ChargeStatus) -> None:
        if status not in (ChargeStatus.EXPIRED, ChargeStatus.CANCELLED):
            raise ValueError("Un cobro sin pago solo vence o se cancela")
        ops = [
            {
                "Update": {
                    "TableName": self._table,
                    "Key": {"PK": self._pk, "SK": _s(f"CHARGE#{charge.id}")},
                    "UpdateExpression": "SET #s = :to REMOVE GSI1PK, GSI1SK",
                    "ConditionExpression": "#s = :from",
                    "ExpressionAttributeNames": _STATUS,
                    "ExpressionAttributeValues": {":to": _s(status.value), ":from": _s("PENDING")},
                }
            }
        ]
        ops += [
            self._debt_update(
                allocation.debt_id,
                "SET reservedCents = reservedCents - :c, availableCents = availableCents + :c",
                "#s = :open AND reservedCents >= :c",
                {":open": _s("OPEN"), ":c": _n(allocation.cents)},
            )
            for allocation in charge.allocations
        ]
        ops.append(
            self._customer_update(
                charge.customer_id,
                reserved=-charge.amount_cents,
                release_own_charge=charge.origin is ChargeOrigin.CUSTOMER,
            )
        )
        self._transact(
            *ops, conflict=Conflict("El cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        )

    def get_charge(self, charge_id: str) -> Charge | None:
        item = self._get(f"CHARGE#{charge_id}")
        return _charge(item) if item else None

    def find_charge_by_reference(self, reference: str) -> Charge | None:
        # El índice es de consistencia eventual: da el id y el cobro se lee
        # después de forma consistente, con su estado al momento.
        items = self._query_all(
            IndexName="GSI2",
            KeyConditionExpression="GSI2PK = :ref",
            FilterExpression="PK = :store",
            ExpressionAttributeValues={":ref": _s(f"PEYREF#{reference}"), ":store": self._pk},
        )
        return self.get_charge(items[0]["chargeId"]) if items else None

    # --- Avisos de mostrador -----------------------------------------------------

    def list_events(self, *, after: str) -> Sequence[CounterEvent]:
        items = self._query_all(
            KeyConditionExpression="PK = :pk AND SK BETWEEN :after AND :end",
            ExpressionAttributeValues={
                ":pk": self._pk,
                ":after": _s(f"EVT#{after}"),
                ":end": _s("EVT#~"),
            },
            ConsistentRead=True,
        )
        return [
            CounterEvent(
                cursor=item["SK"].removeprefix("EVT#"),
                type=item["type"],
                customer_name=item.get("customerName", ""),
                charge_id=item.get("chargeId", ""),
                amount_cents=int(item["amountCents"]),
                created_at=int(item["createdAt"]),
                receipt_id=item.get("receiptId"),
                origin=item.get("origin"),
                customer_id=item.get("customerId"),
                debt_id=item.get("debtId"),
                partial=bool(item.get("partial", False)),
                demo=bool(item.get("demo", False)),
            )
            for item in items
            if item["SK"] != f"EVT#{after}"
        ]

    # --- Corte del dueño ---------------------------------------------------------

    def list_debts_created_between(self, start: int, end: int) -> Sequence[Debt]:
        # El identificador de una nota empieza con el segundo en que se anotó.
        return [
            _debt(item)
            for item in self._query_range(f"DEBT#{id_floor(start)}", f"DEBT#{id_floor(end - 1)}~")
        ]

    def list_receipts_issued_between(self, start: int, end: int) -> Sequence[Receipt]:
        low, high = receipt_range(start, end)
        return [receipt_from_item(item) for item in self._query_range(low, high)]

    def list_outside_closures_between(self, start: int, end: int) -> Sequence[OutsideClosure]:
        low = f"{OUTSIDE_CLOSURE_PREFIX}{_iso(start)}"
        high = f"{OUTSIDE_CLOSURE_PREFIX}{_iso(end - 1)}#~"
        return [
            OutsideClosure(
                debt_id=item["debtId"],
                customer_id=item["customerId"],
                cents=int(item["cents"]),
                closed_at=int(item["closedAt"]),
                by=item["by"],
                by_label=item.get("byLabel"),
            )
            for item in self._query_range(low, high)
        ]

    def list_exceptions_created_between(self, start: int, end: int) -> Sequence[ExceptionRecord]:
        low, high = f"EXC#{_iso(start)}", f"EXC#{_iso(end - 1)}#~"
        return [_exception(item) for item in self._query_range(low, high)]

    def count_open_exceptions(self, *, before: int | None = None) -> int:
        """Casos abiertos, por su índice: solo están en él mientras siguen abiertos."""
        condition = "GSI1PK = :pk"
        values = {":pk": _s(OPEN_EXCEPTIONS_INDEX_KEY), ":store": self._pk}
        if before is not None:
            condition += " AND GSI1SK < :before"
            values[":before"] = _s(_iso(before))
        query: dict[str, Any] = {
            "TableName": self._table,
            "IndexName": "GSI1",
            "KeyConditionExpression": condition,
            "FilterExpression": "PK = :store",
            "ExpressionAttributeValues": values,
            "Select": "COUNT",
        }
        total = 0
        while True:
            page = self._client.query(**query)
            total += page.get("Count", 0)
            if "LastEvaluatedKey" not in page:
                return total
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    # --- Comprobantes ------------------------------------------------------------

    def get_receipt(self, receipt_id: str) -> Receipt | None:
        item = self._get(receipt_sort_key(receipt_id))
        return receipt_from_item(item) if item else None

    def find_receipt_by_folio(self, folio: str) -> Receipt | None:
        pointer = self._get(f"{FOLIO_PREFIX}{folio}")
        return self.get_receipt(pointer["receiptId"]) if pointer else None

    def list_customer_receipts(
        self, customer_id: str, *, limit: int, cursor: str | None = None
    ) -> ReceiptPage:
        values = {
            ":pk": _s(f"CUST#{customer_id}"),
            ":low": _s(RECEIPT_PREFIX),
            # El cursor es la llave del último comprobante visto: sigue lo anterior.
            ":high": _s(cursor if cursor else f"{RECEIPT_PREFIX}~"),
            ":store": self._pk,
        }
        found = self._query_all(
            limit=limit + (2 if cursor else 1),
            IndexName="GSI1",
            KeyConditionExpression="GSI1PK = :pk AND GSI1SK BETWEEN :low AND :high",
            FilterExpression="PK = :store",
            ExpressionAttributeValues=values,
            ScanIndexForward=False,
        )
        found = [item for item in found if item["GSI1SK"] != cursor]
        page = found[:limit]
        by_key = {item["SK"]: item for item in self._batch_get([item["SK"] for item in page])}
        receipts = [receipt_from_item(by_key[item["SK"]]) for item in page if item["SK"] in by_key]
        more = len(found) > limit
        return ReceiptPage(receipts, page[-1]["GSI1SK"] if more and page else None)

    # --- Barrido de vigencias ----------------------------------------------------

    def list_pending_charges(
        self, *, valid_until_at_most: int | None = None, limit: int | None = None
    ) -> Sequence[Charge]:
        condition = "GSI1PK = :pending"
        values = {":pending": _s(PENDING_INDEX_KEY), ":store": self._pk}
        if valid_until_at_most is not None:
            condition += " AND GSI1SK <= :until"
            values[":until"] = _s(f"{valid_until_at_most:010d}#~")
        found = self._query_all(
            limit=limit,
            IndexName="GSI1",
            KeyConditionExpression=condition,
            FilterExpression="PK = :store",
            ExpressionAttributeValues=values,
        )
        # El índice es de consistencia eventual: cada cobro se lee después con
        # su estado al momento, y uno que ya cerró se descarta.
        charges = [_charge(item) for item in self._batch_get([item["SK"] for item in found])]
        pending = [charge for charge in charges if charge.status is ChargeStatus.PENDING]
        return sorted(pending, key=lambda charge: (charge.valid_until, charge.id))

    # --- Bandeja de excepciones --------------------------------------------------

    def list_exceptions(self) -> Sequence[ExceptionRecord]:
        return [_exception(item) for item in self._query_prefix("EXC#")]

    def get_exception(self, exception_id: str) -> ExceptionRecord | None:
        sort_key = exception_sort_key(exception_id)
        item = self._get(sort_key) if sort_key else None
        return _exception(item) if item else None

    def get_payment(self, transaction_id: str) -> PaymentNotification | None:
        item = self._get(f"PAY#{transaction_id}")
        if item is None:
            return None
        date_paid = item.get("datePaid")
        return PaymentNotification(
            transaction_id=item["transactionId"],
            channel=Channel(item["channel"]),
            amount_cents=int(item["amountCents"]),
            pey_reference=item.get("peyReference"),
            api_key_id=item.get("apiKeyId"),
            date_paid=int(date_paid) if date_paid is not None else None,
            num_ref=item.get("numRef"),
            charge_id=item.get("chargeId"),
            demo=item.get("source") == PaymentSource.DEMO.value,
        )

    def resolve_exception(self, exception_id: str, *, note: str, by: str, at: int) -> None:
        sort_key = exception_sort_key(exception_id)
        if sort_key is None:
            raise NotFound("No encontramos ese caso.", "EXCEPTION_NOT_FOUND")
        try:
            self._client.update_item(
                TableName=self._table,
                Key={"PK": self._pk, "SK": _s(sort_key)},
                # Al resolverse sale del índice de casos abiertos.
                UpdateExpression=(
                    "SET #s = :to, resolvedAt = :at, resolvedBy = :by, resolutionNote = :note "
                    "REMOVE GSI1PK, GSI1SK"
                ),
                ConditionExpression="#s = :from",
                ExpressionAttributeNames=_STATUS,
                ExpressionAttributeValues={
                    ":to": _s(ExceptionStatus.RESOLVED.value),
                    ":from": _s(ExceptionStatus.OPEN.value),
                    ":at": _n(at),
                    ":by": _s(by),
                    ":note": _s(note),
                },
            )
        except ClientError as error:
            if error.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                raise
            raise Conflict("Ese caso ya estaba resuelto.", "EXCEPTION_NOT_OPEN") from None

    # --- Utilidades --------------------------------------------------------------

    def _get(self, sort_key: str) -> dict[str, Any] | None:
        response = self._client.get_item(
            TableName=self._table, Key={"PK": self._pk, "SK": _s(sort_key)}, ConsistentRead=True
        )
        item = response.get("Item")
        return _plain(item) if item else None

    def _query_prefix(self, prefix: str) -> list[dict[str, Any]]:
        return self._query_all(
            KeyConditionExpression="PK = :pk AND begins_with(SK, :prefix)",
            ExpressionAttributeValues={":pk": self._pk, ":prefix": _s(prefix)},
            ConsistentRead=True,
        )

    def _query_range(self, low: str, high: str) -> list[dict[str, Any]]:
        """Registros del negocio con llave de orden entre `low` y `high`, ambos incluidos."""
        return self._query_all(
            KeyConditionExpression="PK = :pk AND SK BETWEEN :low AND :high",
            ExpressionAttributeValues={":pk": self._pk, ":low": _s(low), ":high": _s(high)},
            ConsistentRead=True,
        )

    def _query_all(self, limit: int | None = None, **query: Any) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        while True:
            if limit is not None:
                query["Limit"] = limit - len(items)
            page = self._client.query(TableName=self._table, **query)
            items += [_plain(item) for item in page.get("Items", [])]
            if "LastEvaluatedKey" not in page or (limit is not None and len(items) >= limit):
                return items
            query["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def _customer_index(
        self, customer_id: str, prefix: str, *, forward: bool, limit: int | None = None
    ) -> list[dict[str, Any]]:
        """Registros de un cliente en el índice 1 cuya llave de orden empieza con `prefix`."""
        return self._query_all(
            limit=limit,
            IndexName="GSI1",
            KeyConditionExpression="GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
            FilterExpression="PK = :store",
            ExpressionAttributeValues={
                ":pk": _s(f"CUST#{customer_id}"),
                ":prefix": _s(prefix),
                ":store": self._pk,
            },
            ScanIndexForward=forward,
        )

    def _batch_get(self, sort_keys: Sequence[str]) -> list[dict[str, Any]]:
        """Lectura consistente de varios registros del negocio por su llave."""
        items: list[dict[str, Any]] = []
        unique = list(dict.fromkeys(sort_keys))
        for start in range(0, len(unique), _BATCH_GET_SIZE):
            keys = [
                {"PK": self._pk, "SK": _s(key)} for key in unique[start : start + _BATCH_GET_SIZE]
            ]
            while keys:
                response = self._client.batch_get_item(
                    RequestItems={self._table: {"Keys": keys, "ConsistentRead": True}}
                )
                items += [_plain(item) for item in response["Responses"].get(self._table, [])]
                keys = (response.get("UnprocessedKeys") or {}).get(self._table, {}).get("Keys", [])
        return items

    def _debt_update(
        self, debt_id: str, update: str, condition: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        return {
            "Update": {
                "TableName": self._table,
                "Key": {"PK": self._pk, "SK": _s(f"DEBT#{debt_id}")},
                "UpdateExpression": update,
                "ConditionExpression": condition,
                "ExpressionAttributeNames": _STATUS,
                "ExpressionAttributeValues": values,
            }
        }

    def _customer_update(
        self,
        customer_id: str,
        *,
        balance: int = 0,
        reserved: int = 0,
        own_charge: str | None = None,
        release_own_charge: bool = False,
        disputed: int = 0,
        disputed_count: int = 0,
        expect_balance: int | None = None,
        set_oldest: int | None = None,
        clear_oldest: bool = False,
        oldest_if_older: int | None = None,
        oldest_not_after: int | None = None,
        credit_limit: int | None = None,
        no_credit_limit: bool = False,
    ) -> dict[str, Any]:
        """Suma al saldo y a lo apartado del cliente, en la misma transacción que sus notas.

        `own_charge` fija el cobro que el cliente creó desde Mi cuenta y exige
        que no tenga otro; `release_own_charge` lo quita. El estado PENDING del
        cobro, condición de la misma transacción, garantiza que es el suyo.
        """
        update = "ADD balanceCents :balance, reservedCents :reserved"
        condition = _EXISTS
        values = {":balance": _n(balance), ":reserved": _n(reserved)}
        if disputed or disputed_count:
            update += ", disputedCents :disputed, disputedCount :disputes"
            values |= {":disputed": _n(disputed), ":disputes": _n(disputed_count)}
        sets: list[str] = []
        removes: list[str] = []
        if own_charge:
            sets.append(f"{CUSTOMER_CHARGE_ATTRIBUTE} = :own")
            condition += f" AND attribute_not_exists({CUSTOMER_CHARGE_ATTRIBUTE})"
            values[":own"] = _s(own_charge)
        elif release_own_charge:
            removes.append(CUSTOMER_CHARGE_ATTRIBUTE)
        if credit_limit is not None:
            # El límite sigue siendo el leído y el saldo, ya con esta nota, cabe en él.
            condition += (
                f" AND {CREDIT_LIMIT_ATTRIBUTE} = :creditLimit AND balanceCents <= :creditRoom"
            )
            values |= {
                ":creditLimit": _n(credit_limit),
                ":creditRoom": _n(credit_limit - balance),
            }
        elif no_credit_limit:
            condition += f" AND attribute_not_exists({CREDIT_LIMIT_ATTRIBUTE})"
        if expect_balance is not None:
            condition += " AND balanceCents = :seenBalance"
            values[":seenBalance"] = _n(expect_balance)
        if clear_oldest:
            removes.append(OLDEST_ATTRIBUTE)
        elif set_oldest is not None:
            sets.append(f"{OLDEST_ATTRIBUTE} = :oldest")
            values[":oldest"] = _n(set_oldest)
        elif oldest_if_older is not None:
            sets.append(f"{OLDEST_ATTRIBUTE} = :oldest")
            condition += (
                f" AND (attribute_not_exists({OLDEST_ATTRIBUTE}) OR {OLDEST_ATTRIBUTE} > :oldest)"
            )
            values[":oldest"] = _n(oldest_if_older)
        elif oldest_not_after is not None:
            condition += f" AND {OLDEST_ATTRIBUTE} <= :oldest"
            values[":oldest"] = _n(oldest_not_after)
        if sets:
            update += f" SET {', '.join(sets)}"
        if removes:
            update += f" REMOVE {', '.join(removes)}"
        return {
            "Update": {
                "TableName": self._table,
                "Key": {"PK": self._pk, "SK": _s(f"CUST#{customer_id}")},
                "UpdateExpression": update,
                "ConditionExpression": condition,
                "ExpressionAttributeValues": values,
            }
        }

    def _transact(self, *ops: dict[str, Any], conflict: Conflict | None = None) -> None:
        try:
            self._client.transact_write_items(TransactItems=list(ops))
        except ClientError as error:
            codes = _cancellation_codes(error)
            if not _RETRYABLE_CODES.intersection(codes) - {"None"}:
                raise
            raise conflict or Conflict("El estado cambió. Vuelve a intentarlo.") from None


def closed_debt_index_key(debt_id: str, closed_at: int) -> str:
    """Llave del índice 1 de una nota cerrada: sale de las abiertas y entra al historial."""
    return f"{CLOSED_DEBT_PREFIX}{_iso(closed_at)}#{debt_id}"


def _exception(item: dict[str, Any]) -> ExceptionRecord:
    amount = item.get("amountCents")
    resolved_at = item.get("resolvedAt")
    return ExceptionRecord(
        id=exception_id_of(item["SK"]),
        reason=item["reason"],
        detail=item.get("detail", ""),
        status=ExceptionStatus(item.get("status", "OPEN")),
        created_at=int(item["createdAt"]),
        amount_cents=int(amount) if amount is not None else None,
        transaction_id=item.get("transactionId"),
        charge_id=item.get("chargeId"),
        channel=item.get("channel"),
        resolved_at=int(resolved_at) if resolved_at is not None else None,
        resolved_by=item.get("resolvedBy"),
        resolution_note=item.get("resolutionNote"),
    )


def _customer(item: dict[str, Any]) -> Customer:
    return Customer(
        id=item["customerId"],
        name=item["name"],
        phone=item["phone"],
        consent_at=int(item["consentAt"]),
        created_at=int(item["createdAt"]),
        balance_cents=int(item.get("balanceCents", 0)),
        reserved_cents=int(item.get("reservedCents", 0)),
        disputed_cents=int(item.get("disputedCents", 0)),
        disputed_count=int(item.get("disputedCount", 0)),
        oldest_open_debt_at=int(item[OLDEST_ATTRIBUTE]) if OLDEST_ATTRIBUTE in item else None,
        last_paid_at=int(item["lastPaidAt"]) if "lastPaidAt" in item else None,
        link_version=int(item.get("linkVersion", 1)),
        link_enabled=bool(item.get("linkEnabled", True)),
        link_shared_at=int(item["linkSharedAt"]) if "linkSharedAt" in item else None,
        link_last_seen_day=item.get("linkLastSeenDay"),
        customer_charge_id=item.get(CUSTOMER_CHARGE_ATTRIBUTE),
        payday=decode_payday(item["payday"]) if item.get("payday") else None,
        payday_set_by=item.get("paydaySetBy"),
        payday_set_at=int(item["paydaySetAt"]) if "paydaySetAt" in item else None,
        next_due_date=item.get("nextDueDate"),
        auto_push=bool(item.get("autoPush", False)),
        auto_push_consent_at=(
            int(item["autoPushConsentAt"]) if "autoPushConsentAt" in item else None
        ),
        auto_push_consent_by=item.get("autoPushConsentBy"),
        credit_limit_cents=(
            int(item[CREDIT_LIMIT_ATTRIBUTE]) if CREDIT_LIMIT_ATTRIBUTE in item else None
        ),
    )


def _debt(item: dict[str, Any]) -> Debt:
    closed_at = item.get("closedAt")
    disputed_at = item.get("disputedAt")
    resolved_at = item.get("disputeResolvedAt")
    available = item.get("availableCents")
    return Debt(
        id=item["debtId"],
        customer_id=item["customerId"],
        concept=item["concept"],
        amount_cents=int(item["amountCents"]),
        created_by=item["createdBy"],
        created_at=int(item["createdAt"]),
        status=DebtStatus(item["status"]),
        created_by_label=item.get("createdByLabel"),
        paid_cents=int(item.get("paidCents", 0)),
        reserved_cents=int(item.get("reservedCents", 0)),
        forgiven_cents=int(item.get("forgivenCents", 0)),
        forgiven_by=item.get("forgivenBy"),
        forgive_reason=_forgive_reason(item),
        closed_at=int(closed_at) if closed_at is not None else None,
        disputed_at=int(disputed_at) if disputed_at is not None else None,
        dispute_reason=DisputeReason(item["disputeReason"]) if "disputeReason" in item else None,
        dispute_resolved_at=int(resolved_at) if resolved_at is not None else None,
        dispute_resolution=(
            DisputeResolution(item["disputeResolution"]) if "disputeResolution" in item else None
        ),
        dispute_resolved_by=item.get("disputeResolvedBy"),
        stored_available_cents=int(available) if available is not None else None,
    )


def _forgive_reason(item: dict[str, Any]) -> ForgiveReason | None:
    if item["status"] != DebtStatus.FORGIVEN.value:
        return None
    return ForgiveReason(item.get("forgiveReason", ForgiveReason.FORGIVEN.value))


def _charge(item: dict[str, Any]) -> Charge:
    paid_at = item.get("paidAt")
    return Charge(
        id=item["chargeId"],
        customer_id=item["customerId"],
        allocations=tuple(
            Allocation(each["debtId"], int(each["cents"])) for each in item["allocations"]
        ),
        amount_cents=int(item["amountCents"]),
        origin=ChargeOrigin(item.get("origin", ChargeOrigin.COUNTER.value)),
        kind=ChargeKind(item.get("kind", ChargeKind.FULL.value)),
        truncated=bool(item.get("truncated", False)),
        channel=Channel(item["channel"]),
        created_by=item["createdBy"],
        created_at=int(item["createdAt"]),
        valid_until=int(item["validUntil"]),
        status=ChargeStatus(item["status"]),
        pey_reference=item.get("peyReference"),
        qr_string=item.get("qrString"),
        link_url=item.get("linkUrl"),
        paid_at=int(paid_at) if paid_at is not None else None,
        transaction_id=item.get("transactionId"),
        receipt_id=item.get("receiptId"),
        created_by_label=item.get("createdByLabel"),
    )
