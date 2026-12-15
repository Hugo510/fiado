"""Mi cuenta: lo que el cliente ve con su enlace, sin sesión.

Toda entrada es un token. La firma se comprueba antes de leer la base de
datos; después se revisan versión, estado del enlace, caducidad por desuso y
el interruptor del negocio. Un enlace que no sirve responde siempre lo mismo,
sin decir por qué.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime

from fiado.application.charges import Charges
from fiado.application.disputes import Disputes
from fiado.application.paydays import Paydays
from fiado.application.ports import Ledger
from fiado.application.rate_limits import (
    CHARGE_CHECKS,
    NEW_CHARGES,
    NEW_CHARGES_PER_DAY,
    NEW_DISPUTES_PER_DAY,
    PAYDAY_CHANGES,
    PUBLIC_READS,
    RateLimiter,
)
from fiado.application.settings import Settings
from fiado.application.summary import business_zone
from fiado.domain.charges import Charge, ChargeOrigin
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.errors import Conflict, NotFound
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
    min_partial_cents: int = 0
    """Abono mínimo vigente, para que la pantalla de pagar lo diga antes de enviar."""

    @property
    def own_charge(self) -> Charge | None:
        """El cobro en curso que el propio cliente creó, para retomar la espera."""
        own = self.customer.customer_charge_id
        return next((c for c in self.pending_charges if c.id == own), None)


@dataclass(frozen=True, slots=True)
class OwnCharge:
    charge: Charge
    phone_last4: str
    """A qué terminación de celular llega la solicitud."""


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
        charges: Callable[[], Charges],
        paydays: Callable[[], Paydays] | None = None,
        disputes: Callable[[], Disputes] | None = None,
    ) -> None:
        self._disputes = disputes
        self._charges = charges
        self._paydays = paydays
        self._ledger = ledger
        self._signer = signer
        self._settings = settings
        self._limiter = limiter
        self._clock = clock

    def account(self, token: object) -> PublicAccount:
        customer, settings = self._enter(token)
        # Un cobro vencido de este cliente suelta lo que apartó antes de decir
        # cuánto se puede pagar. Los cobros de otros clientes no se tocan aquí.
        if self._charges().expire_due_of(customer.id):
            customer = self._ledger.get_customer(customer.id) or customer
        page = self._ledger.list_customer_receipts(customer.id, limit=RECENT_RECEIPTS)
        if not settings.credit_limits_enabled:
            # Apagado en Ajustes: el cliente no ve un límite que no se aplica.
            customer = replace(customer, credit_limit_cents=None)
        return PublicAccount(
            store_name=settings.store_name,
            customer=customer,
            debts=self._ledger.list_open_debts(customer.id),
            pending_charges=self._charges().pending_of(customer.id),
            receipts=page.receipts,
            min_partial_cents=settings.min_partial_cents,
        )

    # --- Pagar desde su celular -----------------------------------------------------

    def pay(
        self,
        token: object,
        *,
        channel: object,
        amount_cents: object = None,
        everything: object = False,
        idempotency_key: str | None = None,
    ) -> OwnCharge:
        """El cliente crea su cobro: todo lo disponible o una cantidad, por PUSH o QR."""
        customer, _ = self._enter(token)

        def limits() -> None:
            self._limiter.hit(customer.id, NEW_CHARGES)
            self._limiter.hit(customer.id, NEW_CHARGES_PER_DAY)

        charge = self._charges().create_for_customer(
            customer.id,
            channel=channel,
            amount_cents=amount_cents,
            everything=everything is True,
            idempotency_key=idempotency_key,
            before_new=limits,
        )
        return OwnCharge(charge, customer.phone[-4:])

    def charge(self, token: object, charge_id: str) -> OwnCharge:
        """Uno de sus cobros. El de otro cliente responde igual que uno que no existe."""
        customer, _ = self._enter(token)
        self._own(customer, charge_id)
        return OwnCharge(self._charges().get(charge_id), customer.phone[-4:])

    def verify_charge(self, token: object, charge_id: str) -> OwnCharge:
        """«Ya pagué, revisar»: pregunta a pey y registra por el camino del aviso."""
        customer, _ = self._enter(token)
        self._own(customer, charge_id)
        self._limiter.hit(customer.id, CHARGE_CHECKS)
        return OwnCharge(self._charges().verify(charge_id), customer.phone[-4:])

    def act_on_own_charge(
        self, token: object, charge_id: str, action: Callable[[str], Charge]
    ) -> OwnCharge:
        """Una acción sobre uno de sus cobros que cuenta como crear un cobro: exige
        el mismo enlace firmado y los mismos límites de uso."""
        customer, _ = self._enter(token)
        self._own(customer, charge_id)
        self._limiter.hit(customer.id, NEW_CHARGES)
        self._limiter.hit(customer.id, NEW_CHARGES_PER_DAY)
        return OwnCharge(action(charge_id), customer.phone[-4:])

    def cancel_charge(self, token: object, charge_id: str) -> OwnCharge:
        """Cancela el cobro que el cliente creó. Los de la tienda los cancela la tienda."""
        customer, _ = self._enter(token)
        found = self._own(customer, charge_id)
        if found.origin is not ChargeOrigin.CUSTOMER:
            raise Conflict("Ese cobro lo hizo la tienda. Pide ahí que lo cancelen.", "STORE_CHARGE")
        return OwnCharge(self._charges().cancel(charge_id), customer.phone[-4:])

    # --- Día de pago ------------------------------------------------------------------

    def set_payday(
        self, token: object, *, frequency: object, day: object = None, auto_push: object = None
    ) -> Customer:
        """El cliente fija, cambia o quita su día de pago, y enciende o apaga el cobro
        automático. Encenderlo aquí es su consentimiento."""
        customer, _ = self._enter(token)
        if self._paydays is None:  # pragma: no cover - siempre se inyecta fuera de pruebas
            raise NotFound("La ruta no existe.", "NOT_FOUND")
        self._limiter.hit(customer.id, PAYDAY_CHANGES)
        return self._paydays().set_by_customer(
            customer.id, frequency=frequency, day=day, auto_push=auto_push
        )

    # --- «No reconozco esta nota» ------------------------------------------------------

    def dispute(self, token: object, debt_id: str, *, reason: object) -> Debt:
        """El cliente pone en duda una de sus notas abiertas. Cinco al día."""
        customer, _ = self._enter(token)
        return self._dispute_cases().mark(
            customer,
            debt_id,
            reason,
            before_new=lambda: self._limiter.hit(customer.id, NEW_DISPUTES_PER_DAY),
        )

    def withdraw_dispute(self, token: object, debt_id: str) -> Debt:
        customer, _ = self._enter(token)
        return self._dispute_cases().withdraw(customer, debt_id)

    def _dispute_cases(self) -> Disputes:
        if self._disputes is None:  # pragma: no cover - siempre se inyecta fuera de pruebas
            raise NotFound("La ruta no existe.", "NOT_FOUND")
        return self._disputes()

    def phone_last4(self, charge: Charge) -> str:
        """La terminación del celular del dueño de un cobro, ya comprobado su enlace."""
        customer = self._ledger.get_customer(charge.customer_id)
        return customer.phone[-4:] if customer else ""

    def _own(self, customer: Customer, charge_id: str) -> Charge:
        plausible = 0 < len(charge_id) <= 64 and charge_id.isalnum()
        found = self._ledger.get_charge(charge_id) if plausible else None
        if found is None or found.customer_id != customer.id:
            raise NotFound("No encontramos ese cobro.", "CHARGE_NOT_FOUND")
        return found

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
