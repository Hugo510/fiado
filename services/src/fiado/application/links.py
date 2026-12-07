"""El enlace de Mi cuenta visto desde la tienda: compartir, anular y desactivar."""

from collections.abc import Callable
from dataclasses import dataclass

from fiado.application.ports import Ledger
from fiado.application.settings import Settings
from fiado.domain.customers import Customer
from fiado.domain.errors import NotFound, ValidationError
from fiado.domain.links import LinkSigner


@dataclass(frozen=True, slots=True)
class AccountLink:
    customer: Customer
    token: str
    enabled: bool
    public_account_enabled: bool
    """Apagado por el dueño: ningún enlace del negocio abre, aunque este esté activo."""


class Links:
    def __init__(
        self,
        *,
        ledger: Ledger,
        signer: Callable[[], LinkSigner],
        settings: Settings,
        clock: Callable[[], int],
    ) -> None:
        self._ledger = ledger
        self._signer = signer
        self._settings = settings
        self._clock = clock

    def share(self, customer_id: str) -> AccountLink:
        """El enlace vigente. Pedirlo cuenta como compartirlo: revive uno caducado."""
        customer = self._customer(customer_id)
        self._ledger.mark_link_shared(customer.id, at=self._clock())
        return self._link(customer)

    def rotate(self, customer_id: str) -> AccountLink:
        """Anula el enlace: el anterior deja de servir al instante y nace otro."""
        self._customer(customer_id)
        return self._link(self._ledger.rotate_link(customer_id, at=self._clock()))

    def set_enabled(self, customer_id: str, enabled: object) -> AccountLink:
        if not isinstance(enabled, bool):
            raise ValidationError(
                "Indica si el enlace queda activo o desactivado.", "INVALID_LINK_STATE"
            )
        self._customer(customer_id)
        return self._link(self._ledger.set_link_enabled(customer_id, enabled))

    def receipt_token(self, receipt_id: str) -> str:
        return self._signer().receipt_token(receipt_id)

    def _link(self, customer: Customer) -> AccountLink:
        return AccountLink(
            customer=customer,
            token=self._signer().account_token(customer.id, customer.link_version),
            enabled=customer.link_enabled,
            public_account_enabled=self._settings.current().public_account_enabled,
        )

    def _customer(self, customer_id: str) -> Customer:
        plausible = 0 < len(customer_id) <= 64 and customer_id.isalnum()
        customer = self._ledger.get_customer(customer_id) if plausible else None
        if customer is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        return customer
