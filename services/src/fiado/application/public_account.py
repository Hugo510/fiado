"""Mi cuenta: lo que el cliente ve con su enlace, sin sesión.

Toda entrada es un token. La firma se comprueba antes de leer la base de
datos; después se revisan versión, estado del enlace, caducidad por desuso y
el interruptor del negocio. Un enlace que no sirve responde siempre lo mismo,
sin decir por qué.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime

from fiado.application.ports import Ledger
from fiado.application.rate_limits import PUBLIC_READS, RateLimiter
from fiado.application.settings import Settings
from fiado.application.summary import business_zone
from fiado.domain.charges import Charge
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.errors import NotFound
from fiado.domain.links import LinkSigner, link_idle_expired, link_last_activity
from fiado.domain.receipts import Receipt
from fiado.domain.settings import StoreSettings

RECENT_RECEIPTS = 20


@dataclass(frozen=True, slots=True)
class PublicAccount:
    store_name: str
    customer: Customer
    debts: Sequence[Debt]
    """Solo las abiertas, de la más vieja a la más nueva."""
    pending_charges: Sequence[Charge]
    receipts: Sequence[Receipt]


@dataclass(frozen=True, slots=True)
class OwnReceipt:
    store_name: str
    receipt: Receipt
    share_token: str


@dataclass(frozen=True, slots=True)
class VerifiedReceipt:
    """Lo mínimo que se le dice a quien comprueba un comprobante."""

    store_name: str
    receipt: Receipt


class PublicAccess:
    def __init__(
        self,
        *,
        ledger: Ledger,
        signer: Callable[[], LinkSigner],
        settings: Settings,
        limiter: RateLimiter,
        clock: Callable[[], int],
    ) -> None:
        self._ledger = ledger
        self._signer = signer
        self._settings = settings
        self._limiter = limiter
        self._clock = clock

    def account(self, token: object) -> PublicAccount:
        customer, settings = self._enter(token)
        now = self._clock()
        pending = [
            charge
            for charge in self._ledger.list_pending_charges()
            if charge.customer_id == customer.id and not charge.should_expire(now)
        ]
        page = self._ledger.list_customer_receipts(customer.id, limit=RECENT_RECEIPTS)
        return PublicAccount(
            store_name=settings.store_name,
            customer=customer,
            debts=self._ledger.list_open_debts(customer.id),
            pending_charges=pending,
            receipts=page.receipts,
        )

    def receipt(self, token: object, receipt_id: str) -> OwnReceipt:
        """Uno de sus comprobantes. El de otro cliente responde igual que uno que no existe."""
        customer, settings = self._enter(token)
        plausible = 0 < len(receipt_id) <= 64 and receipt_id.isalnum()
        found = self._ledger.get_receipt(receipt_id) if plausible else None
        if found is None or found.customer_id != customer.id:
            raise _receipt_not_found()
        return OwnReceipt(settings.store_name, found, self._signer().receipt_token(found.id))

    def verify_receipt(self, token: object) -> VerifiedReceipt:
        """Comprobación pública con el token del comprobante: existe o puede ser falso."""
        receipt_id = self._signer().verify_receipt(token)
        if receipt_id is None:
            raise _receipt_not_found()
        self._limiter.hit(f"RCPT:{receipt_id}", PUBLIC_READS)
        found = self._ledger.get_receipt(receipt_id)
        if found is None:
            raise _receipt_not_found()
        return VerifiedReceipt(self._settings.current().store_name, found)

    def _enter(self, token: object) -> tuple[Customer, StoreSettings]:
        claim = self._signer().verify_account(token)
        if claim is None:
            raise _link_invalid()
        # Solo con una firma nuestra se lee la base de datos.
        settings = self._settings.current()
        customer = self._ledger.get_customer(claim.customer_id)
        today = self._day(self._clock(), settings)
        if (
            customer is None
            or not settings.public_account_enabled
            or not customer.link_enabled
            or customer.link_version != claim.version
            or self._idle_expired(customer, today, settings)
        ):
            raise _link_invalid()
        # El límite cuenta solo enlaces vigentes: uno anulado no gasta el del cliente.
        self._limiter.hit(customer.id, PUBLIC_READS)
        if customer.link_last_seen_day != today.isoformat():
            self._ledger.mark_link_seen(customer.id, day=today.isoformat())
        return customer, settings

    def _idle_expired(self, customer: Customer, today: date, settings: StoreSettings) -> bool:
        shared = customer.link_shared_at
        last = link_last_activity(
            self._day(customer.created_at, settings),
            self._day(shared, settings) if shared is not None else None,
            date.fromisoformat(customer.link_last_seen_day)
            if customer.link_last_seen_day
            else None,
        )
        return link_idle_expired(last, today, settings.link_idle_days)

    @staticmethod
    def _day(moment: int, settings: StoreSettings) -> date:
        return datetime.fromtimestamp(moment, tz=business_zone(settings.timezone)).date()


def _link_invalid() -> NotFound:
    return NotFound("Este enlace no sirve. Pide un enlace nuevo en la tienda.", "LINK_INVALID")


def _receipt_not_found() -> NotFound:
    return NotFound("No encontramos este comprobante. Puede ser falso.", "RECEIPT_NOT_FOUND")
