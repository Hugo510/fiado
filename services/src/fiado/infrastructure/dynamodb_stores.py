"""El directorio de negocios en la tabla única.

- `STORE#<storeId>` / `META`: el negocio y su cuenta (sin la CLABE).
- `USER#<sub>` / `STORE`: a qué negocio pertenece esa cuenta de usuario.
- `STORES` / `STORE#<storeId>`: la lista de negocios, con el estado de su
  cuenta, para los procesos que corren solos. Nada aquí hace `Scan`.
"""

from collections.abc import Sequence
from typing import Any

from botocore.exceptions import ClientError

from fiado.application.ports import StoreAlreadyRegistered
from fiado.domain.stores import BankAccount, CodiStatus, Store, codi_status

META_KEY = "META"
USER_STORE_KEY = "STORE"
REGISTRY_PK = "STORES"
_SETTLED = (CodiStatus.ACTIVE.value, CodiStatus.ERROR.value)


def _s(value: str) -> dict[str, str]:
    return {"S": value}


def _n(value: int) -> dict[str, str]:
    return {"N": str(value)}


class DynamoDbStoreDirectory:
    def __init__(self, *, client: Any, table_name: str) -> None:
        self._client = client
        self._table = table_name

    def store_of(self, user_id: str) -> str | None:
        found = self._client.get_item(
            TableName=self._table,
            Key={"PK": _s(f"USER#{user_id}"), "SK": _s(USER_STORE_KEY)},
            ConsistentRead=True,
        ).get("Item")
        return found["storeId"]["S"] if found else None

    def get(self, store_id: str) -> Store | None:
        found = self._client.get_item(
            TableName=self._table,
            Key={"PK": _s(f"STORE#{store_id}"), "SK": _s(META_KEY)},
            ConsistentRead=True,
        ).get("Item")
        if not found or found.get("entity", {}).get("S") != "Store":
            return None
        return Store(
            id=store_id,
            name=found["name"]["S"],
            owner_id=found["ownerId"]["S"],
            created_at=int(found["createdAt"]["N"]),
            bank_account=BankAccount(
                pey_id=found["bankAccountId"]["S"],
                clabe_last4=found["clabeLast4"]["S"],
                status=codi_status(found["codiStatus"]["S"]),
                registered_at=int(found["bankRegisteredAt"]["N"]),
                checked_at=int(found["bankCheckedAt"]["N"]),
                activated_at=int(found["bankActivatedAt"]["N"])
                if "bankActivatedAt" in found
                else None,
                error_message=found["bankErrorMessage"]["S"]
                if "bankErrorMessage" in found
                else None,
            ),
        )

    def add(self, store: Store) -> None:
        meta = {
            "PK": _s(f"STORE#{store.id}"),
            "SK": _s(META_KEY),
            "entity": _s("Store"),
            "name": _s(store.name),
            "ownerId": _s(store.owner_id),
            "createdAt": _n(store.created_at),
            **_account_attributes(store.bank_account),
        }
        try:
            self._client.transact_write_items(
                TransactItems=[
                    {
                        "Put": {
                            "TableName": self._table,
                            "Item": {
                                "PK": _s(f"USER#{store.owner_id}"),
                                "SK": _s(USER_STORE_KEY),
                                "entity": _s("StoreMember"),
                                "storeId": _s(store.id),
                                "role": _s("owner"),
                                "createdAt": _n(store.created_at),
                            },
                            "ConditionExpression": "attribute_not_exists(PK)",
                        }
                    },
                    {
                        "Put": {
                            "TableName": self._table,
                            "Item": meta,
                            "ConditionExpression": "attribute_not_exists(PK)",
                        }
                    },
                    {"Put": {"TableName": self._table, "Item": _registry_item(store.id, store)}},
                ]
            )
        except ClientError as error:
            if error.response["Error"]["Code"] == "TransactionCanceledException":
                raise StoreAlreadyRegistered(store.owner_id) from None
            raise

    def save_bank_account(self, store_id: str, account: BankAccount) -> None:
        names = {"#status": "codiStatus"}
        values: dict[str, Any] = {
            ":status": _s(account.status.value),
            ":checked": _n(account.checked_at),
        }
        sets = ["#status = :status", "bankCheckedAt = :checked"]
        removes = []
        if account.activated_at is not None:
            sets.append("bankActivatedAt = :activated")
            values[":activated"] = _n(account.activated_at)
        if account.error_message:
            sets.append("bankErrorMessage = :error")
            values[":error"] = _s(account.error_message[:300])
        else:
            removes.append("bankErrorMessage")
        expression = "SET " + ", ".join(sets) + (" REMOVE " + ", ".join(removes) if removes else "")
        self._client.transact_write_items(
            TransactItems=[
                {
                    "Update": {
                        "TableName": self._table,
                        "Key": {"PK": _s(f"STORE#{store_id}"), "SK": _s(META_KEY)},
                        "UpdateExpression": expression,
                        "ConditionExpression": "attribute_exists(PK)",
                        "ExpressionAttributeNames": names,
                        "ExpressionAttributeValues": values,
                    }
                },
                {
                    "Update": {
                        "TableName": self._table,
                        "Key": {"PK": _s(REGISTRY_PK), "SK": _s(f"STORE#{store_id}")},
                        "UpdateExpression": "SET #status = :status",
                        "ExpressionAttributeNames": names,
                        "ExpressionAttributeValues": {":status": _s(account.status.value)},
                    }
                },
            ]
        )

    def list_ids(self) -> Sequence[str]:
        return [item["storeId"]["S"] for item in self._registry()]

    def awaiting_activation(self) -> Sequence[str]:
        return [
            item["storeId"]["S"]
            for item in self._registry()
            if item["codiStatus"]["S"] not in _SETTLED
        ]

    def _registry(self) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        start: dict[str, Any] | None = None
        while True:
            query: dict[str, Any] = {
                "TableName": self._table,
                "KeyConditionExpression": "PK = :pk",
                "ExpressionAttributeValues": {":pk": _s(REGISTRY_PK)},
                "ConsistentRead": True,
            }
            if start:
                query["ExclusiveStartKey"] = start
            page = self._client.query(**query)
            items.extend(page.get("Items", []))
            start = page.get("LastEvaluatedKey")
            if not start:
                return items


def _account_attributes(account: BankAccount) -> dict[str, Any]:
    attributes: dict[str, Any] = {
        "bankAccountId": _s(account.pey_id),
        "clabeLast4": _s(account.clabe_last4),
        "codiStatus": _s(account.status.value),
        "bankRegisteredAt": _n(account.registered_at),
        "bankCheckedAt": _n(account.checked_at),
    }
    if account.activated_at is not None:
        attributes["bankActivatedAt"] = _n(account.activated_at)
    if account.error_message:
        attributes["bankErrorMessage"] = _s(account.error_message[:300])
    return attributes


def _registry_item(store_id: str, store: Store) -> dict[str, Any]:
    return {
        "PK": _s(REGISTRY_PK),
        "SK": _s(f"STORE#{store_id}"),
        "entity": _s("StoreRegistry"),
        "storeId": _s(store_id),
        "codiStatus": _s(store.bank_account.status.value),
        "createdAt": _n(store.created_at),
    }
