"""pey de mentira para la siembra: no sale a la red ni crea códigos reales.

Los cobros sembrados se pagan enseguida con un pago simulado; pedirle a pey un
código real para cada uno gastaría su límite de llamadas sin que nadie lo
vaya a escanear. La aplicación en uso sigue hablando con el pey configurado.
"""

from collections.abc import Callable, Mapping
from typing import Any

from fiado.application.ports import (
    ChargeMetadata,
    PaymentLink,
    PushCharge,
    QrCharge,
    TransactionPage,
)

SEED_REFERENCE_PREFIX = "DEMO-SEED-"


class SeedOnlyGateway(RuntimeError):
    """La siembra pidió a pey algo que no es un código de cobro."""


class SeedPeyGateway:
    def __init__(self, *, new_token: Callable[[], str]) -> None:
        self._new_token = new_token

    def create_qr(
        self,
        *,
        amount_cents: int,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
        generate_image: bool = False,
    ) -> QrCharge:
        reference = f"{SEED_REFERENCE_PREFIX}{self._new_token()}"
        return QrCharge(id=reference, qr_string=reference, qr_image=None)

    def create_push(self, **_: Any) -> PushCharge:
        raise SeedOnlyGateway("La siembra no manda solicitudes al celular.")

    def create_payment_link(self, **_: Any) -> PaymentLink:
        raise SeedOnlyGateway("La siembra no crea links de pago.")

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None) -> TransactionPage:
        raise SeedOnlyGateway("La siembra no consulta a pey.")

    def get_transaction(self, transaction_id: str) -> Mapping[str, Any]:
        raise SeedOnlyGateway("La siembra no consulta a pey.")
