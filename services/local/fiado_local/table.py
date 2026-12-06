"""Crea en DynamoDB Local la misma tabla que define infra/lib/data-stack.ts.

El esquema vive en `services/local/table.json`; una prueba de infra comprueba
que coincide con la plantilla que sintetiza CDK.
"""

import json
import os
from pathlib import Path
from typing import Any

import boto3

from fiado_local.env import load_env, require_local

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "table.json"


def load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def _key_schema(partition_key: str, sort_key: str | None) -> list[dict[str, str]]:
    keys = [{"AttributeName": partition_key, "KeyType": "HASH"}]
    if sort_key:
        keys.append({"AttributeName": sort_key, "KeyType": "RANGE"})
    return keys


def ensure_table(client: Any, table_name: str) -> bool:
    """Crea la tabla si no existe. Devuelve `True` si la creó."""
    try:
        client.describe_table(TableName=table_name)
        return False
    except client.exceptions.ResourceNotFoundException:
        pass

    schema = load_schema()
    indexes = schema["globalSecondaryIndexes"]
    attributes = {schema["partitionKey"], schema["sortKey"]}
    for index in indexes:
        attributes.update(filter(None, (index["partitionKey"], index.get("sortKey"))))

    client.create_table(
        TableName=table_name,
        BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[
            {"AttributeName": name, "AttributeType": "S"} for name in sorted(attributes)
        ],
        KeySchema=_key_schema(schema["partitionKey"], schema["sortKey"]),
        GlobalSecondaryIndexes=[
            {
                "IndexName": index["indexName"],
                "KeySchema": _key_schema(index["partitionKey"], index.get("sortKey")),
                "Projection": {"ProjectionType": "ALL"},
            }
            for index in indexes
        ],
    )
    client.get_waiter("table_exists").wait(TableName=table_name)
    client.update_time_to_live(
        TableName=table_name,
        TimeToLiveSpecification={
            "Enabled": True,
            "AttributeName": schema["timeToLiveAttribute"],
        },
    )
    return True


def main() -> None:
    load_env()
    require_local()
    table_name = os.environ["TABLE_NAME"]
    created = ensure_table(boto3.client("dynamodb"), table_name)
    print(f"Tabla {table_name}: {'creada' if created else 'ya existía'}")


if __name__ == "__main__":
    main()
