"""Restablecer la demostración: borrar todo lo del negocio y sembrar de nuevo.

Es el único lugar de la aplicación que lee una partición completa, y solo
puede ser la del negocio de demostración: el identificador se exige dos veces,
al construir el borrador y en cada llamada.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from fiado.demo.seed import SeedReport
from fiado.demo_mode import DEMO_STORE_ID, DemoStoreMismatch, require_demo_store

_BATCH = 25  # tope de BatchWriteItem


class DemoPartition:
    """Lo guardado del negocio de demostración en la tabla."""

    def __init__(self, *, client: Any, table_name: str, store_id: str) -> None:
        require_demo_store(store_id)
        self._client = client
        self._table = table_name
        self._pk = {"S": f"STORE#{store_id}"}

    def purge(self) -> int:
        """Borra todos los renglones de la partición. Devuelve cuántos."""
        deleted = 0
        start: dict[str, Any] | None = None
        while True:
            query: dict[str, Any] = {
                "TableName": self._table,
                "KeyConditionExpression": "PK = :pk",
                "ExpressionAttributeValues": {":pk": self._pk},
                "ProjectionExpression": "PK, SK",
                "ConsistentRead": True,
            }
            if start:
                query["ExclusiveStartKey"] = start
            page = self._client.query(**query)
            keys = [{"PK": item["PK"], "SK": item["SK"]} for item in page.get("Items", [])]
            for index in range(0, len(keys), _BATCH):
                self._delete(keys[index : index + _BATCH])
            deleted += len(keys)
            start = page.get("LastEvaluatedKey")
            if not start:
                return deleted

    def _delete(self, keys: list[dict[str, Any]]) -> None:
        pending = [{"DeleteRequest": {"Key": key}} for key in keys]
        for _ in range(8):
            response = self._client.batch_write_item(RequestItems={self._table: pending})
            pending = response.get("UnprocessedItems", {}).get(self._table, [])
            if not pending:
                return
        raise RuntimeError("No se pudo terminar de borrar la demostración; vuelve a intentarlo.")


@dataclass(frozen=True, slots=True)
class ResetReport:
    deleted: int
    seeded: SeedReport


class ResetDemo:
    def __init__(
        self,
        *,
        store_id: str,
        purge: Callable[[], int],
        seed: Callable[[], SeedReport],
    ) -> None:
        require_demo_store(store_id)
        self._purge = purge
        self._seed = seed

    def execute(self, store_id: object) -> ResetReport:
        """`store_id` es el negocio que quien llama cree estar restableciendo."""
        if store_id != DEMO_STORE_ID:
            raise DemoStoreMismatch(
                "Solo se restablece el negocio de demostración, y hay que nombrarlo."
            )
        deleted = self._purge()
        return ResetReport(deleted=deleted, seeded=self._seed())
