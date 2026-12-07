"""Comprobantes: consulta en vivo. Nacen al saldar un pago y nunca a mano."""

from fiado.application.ports import Ledger, ReceiptPage
from fiado.domain.errors import NotFound, ValidationError
from fiado.domain.receipts import Receipt, normalize_folio

PAGE_SIZE = 20
_MAX_CURSOR_LENGTH = 120


class Receipts:
    def __init__(self, *, ledger: Ledger) -> None:
        self._ledger = ledger

    def get(self, receipt_id: str) -> Receipt:
        receipt = self._ledger.get_receipt(receipt_id) if _plausible(receipt_id) else None
        if receipt is None:
            raise _not_found()
        return receipt

    def by_folio(self, folio: object) -> Receipt:
        """Busca por lo que alguien tecleó o dictó. Un folio que no existe puede ser falso."""
        receipt = self._ledger.find_receipt_by_folio(normalize_folio(folio))
        if receipt is None:
            raise _not_found()
        return receipt

    def of_customer(self, customer_id: str, *, cursor: str | None = None) -> ReceiptPage:
        if self._ledger.get_customer(customer_id) is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        if cursor is not None and (
            len(cursor) > _MAX_CURSOR_LENGTH or not cursor.startswith("RCPT#") or "~" in cursor
        ):
            raise ValidationError("El cursor no es válido.", "INVALID_CURSOR")
        return self._ledger.list_customer_receipts(customer_id, limit=PAGE_SIZE, cursor=cursor)


def _plausible(receipt_id: str) -> bool:
    return 0 < len(receipt_id) <= 64 and receipt_id.isalnum()


def _not_found() -> NotFound:
    return NotFound("No encontramos este comprobante. Puede ser falso.", "RECEIPT_NOT_FOUND")
