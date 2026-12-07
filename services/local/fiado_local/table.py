"""Crea en DynamoDB Local la misma tabla que define infra/lib/data-stack.ts.

El esquema vive en `services/local/table.json`; una prueba de infra comprueba
que coincide con la plantilla que sintetiza CDK.
"""

import json
import os
import sys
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


def reset_simulator_state(state_path: str | None) -> bool:
    """Borra el archivo de estado del simulador. Devuelve `True` si existía."""
    if not state_path:
        return False
    path = Path(state_path)
    if not path.is_file():
        return False
    path.unlink()
    return True


def prepare(client: Any, table_name: str, simulator_state: str | None) -> tuple[bool, bool]:
    """Deja lista la tabla y devuelve `(tabla creada, simulador limpiado)`.

    DynamoDB Local corre en memoria: si la tabla es nueva, la base arrancó
    vacía y los cobros que recuerde el simulador ya no tienen contraparte, así
    que su estado se borra. Si la tabla ya existía, el simulador se conserva.
    """
    created = ensure_table(client, table_name)
    return created, created and reset_simulator_state(simulator_state)


def drop_table(client: Any, table_name: str) -> bool:
    """Borra la tabla local. Devuelve `True` si existía."""
    require_local()
    try:
        client.delete_table(TableName=table_name)
    except client.exceptions.ResourceNotFoundException:
        return False
    client.get_waiter("table_not_exists").wait(TableName=table_name)
    return True


def main() -> None:
    load_env()
    require_local()
    table_name = os.environ["TABLE_NAME"]
    if "--reset" in sys.argv[1:]:
        # Empieza de cero: se pierden los datos de prueba y los cobros del simulador.
        dropped = drop_table(boto3.client("dynamodb"), table_name)
        print(f"Tabla {table_name}: {'borrada' if dropped else 'no existía'}")
    created, reset = prepare(
        boto3.client("dynamodb"), table_name, os.environ.get("PEY_SIMULATOR_STATE")
    )
    print(f"Tabla {table_name}: {'creada' if created else 'ya existía'}")
    if reset:
        print("Simulador de pey: estado anterior borrado (la base arrancó vacía)")


if __name__ == "__main__":
    main()
