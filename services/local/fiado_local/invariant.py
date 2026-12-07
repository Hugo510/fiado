"""Verificador del invariante de saldos sobre la tabla local.

Lee TODO el negocio: es una herramienta de pruebas y de diagnóstico local, no
una función de la aplicación, y se niega a correr fuera del entorno local.

    npm run check:saldos
"""

import os
import sys
from typing import Any

import boto3

from fiado.domain.invariants import balance_violations
from fiado.infrastructure.dynamodb_ledger import _charge, _customer, _debt, _plain
from fiado.infrastructure.dynamodb_receipts import receipt_from_item
from fiado_local.env import load_env, require_local


class BalanceInvariantBroken(AssertionError):
    """Los saldos de la tabla no cuadran."""


def _partition(client: Any, table_name: str, store_id: str, prefix: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    query: dict[str, Any] = {
        "TableName": table_name,
        "KeyConditionExpression": "PK = :pk AND begins_with(SK, :prefix)",
        "ExpressionAttributeValues": {
            ":pk": {"S": f"STORE#{store_id}"},
            ":prefix": {"S": prefix},
        },
        "ConsistentRead": True,
    }
    while True:
        page = client.query(**query)
        items += [_plain(item) for item in page.get("Items", [])]
        if "LastEvaluatedKey" not in page:
            return items
        query["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def violations(client: Any, table_name: str, store_id: str) -> list[str]:
    """Reglas rotas en la tabla, incluida la copia de lo disponible de cada nota."""
    require_local()
    raw_debts = _partition(client, table_name, store_id, "DEBT#")
    receipts = [
        receipt_from_item(item) for item in _partition(client, table_name, store_id, "RCPT#")
    ]
    problems = balance_violations(
        (_customer(item) for item in _partition(client, table_name, store_id, "CUST#")),
        (_debt(item) for item in raw_debts),
        (_charge(item) for item in _partition(client, table_name, store_id, "CHARGE#")),
        receipts,
    )
    pointers = {
        item["SK"].removeprefix("FOLIO#"): item["receiptId"]
        for item in _partition(client, table_name, store_id, "FOLIO#")
    }
    if pointers != {receipt.folio: receipt.id for receipt in receipts}:
        problems.append("los folios guardados no corresponden uno a uno con los comprobantes")
    for item in raw_debts:
        debt = _debt(item)
        # `availableCents` es la condición de "apartar": debe seguir a la nota.
        if int(item.get("availableCents", -1)) != debt.available_cents:
            problems.append(
                f"nota {debt.id}: guarda disponible {item.get('availableCents')} "
                f"y le corresponde {debt.available_cents}"
            )
    for item in _partition(client, table_name, store_id, "CHARGE#"):
        indexed = item.get("GSI1PK") == "PENDING"
        if indexed != (item["status"] == "PENDING"):
            problems.append(f"cobro {item['chargeId']}: su lugar en el índice de pendientes no va")
    for item in _partition(client, table_name, store_id, "EXC#"):
        indexed = item.get("GSI1PK") == "EXCOPEN"
        if indexed != (item["status"] == "OPEN"):
            problems.append("un caso por revisar no está donde va en el índice de abiertos")
    return problems


def assert_balances(client: Any, table_name: str, store_id: str) -> None:
    problems = violations(client, table_name, store_id)
    if problems:
        raise BalanceInvariantBroken("Los saldos no cuadran:\n- " + "\n- ".join(problems))


def main() -> None:
    load_env()
    require_local()
    problems = violations(
        boto3.client("dynamodb"), os.environ["TABLE_NAME"], os.environ["STORE_ID"]
    )
    if problems:
        print("Los saldos no cuadran:")
        for problem in problems:
            print(f"- {problem}")
        sys.exit(1)
    print("Los saldos cuadran.")


if __name__ == "__main__":
    main()
