"""Casos de uso de cobros: crear, consultar, vencer y verificar el pago."""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from fiado.application.ports import ChargeMetadata, IdempotencyKeyUsed, Ledger, PeyGateway
from fiado.application.verify_payment import VerifyPeyPayment
from fiado.domain.charges import Charge, ChargeStatus, new_charge, pey_concept
from fiado.domain.debts import Debt, DebtStatus
from fiado.domain.errors import Conflict, NotFound, ValidationError
from fiado.domain.payments import Channel
from fiado.domain.roles import Actor

QR_VALIDITY_SECONDS = 600
PUSH_VALIDITY_SECONDS = 600
"""El máximo que admite pey para la solicitud al celular no está documentado."""
LINK_VALIDITY_SECONDS = 24 * 60 * 60
"""pey no recibe vigencia para el link: esta es la nuestra."""
_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


@dataclass(frozen=True, slots=True)
class ChargeSettings:
    store_id: str
    bank_account_id: Callable[[], str | None]
    web_url: str | None = None
    """Dirección HTTPS del sitio, a donde vuelve el cliente tras pagar un link."""


class Charges:
    def __init__(
        self,
        *,
        ledger: Ledger,
        pey: Callable[[], PeyGateway],
        verifier: Callable[[], VerifyPeyPayment],
        settings: ChargeSettings,
        clock: Callable[[], int],
        new_id: Callable[[], str],
    ) -> None:
        self._ledger = ledger
        self._pey = pey
        self._verifier = verifier
        self._settings = settings
        self._clock = clock
        self._new_id = new_id

    def create(
        self,
        actor: Actor,
        *,
        debt_ids: object,
        channel: object,
        idempotency_key: str | None = None,
    ) -> Charge:
        if idempotency_key is not None and not _IDEMPOTENCY_KEY.fullmatch(idempotency_key):
            raise ValidationError(
                "La clave de idempotencia no es válida.", "INVALID_IDEMPOTENCY_KEY"
            )
        if idempotency_key and (existing := self._existing(idempotency_key)):
            return existing  # doble toque: el mismo cobro, sin llamar otra vez a pey

        charge_channel = _channel(channel)
        if charge_channel is Channel.LINK and not (self._settings.web_url or "").startswith(
            "https://"
        ):
            raise Conflict(
                "El link de pago todavía no está disponible en esta instalación.",
                "CHANNEL_UNAVAILABLE",
            )
        debts = self._debts(debt_ids)
        customer = self._ledger.get_customer(debts[0].customer_id)
        if customer is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")

        now = self._clock()
        validity = {
            Channel.QR: QR_VALIDITY_SECONDS,
            Channel.PUSH: PUSH_VALIDITY_SECONDS,
            Channel.LINK: LINK_VALIDITY_SECONDS,
        }[charge_channel]
        charge = new_charge(
            charge_id=self._new_id(),
            customer=customer,
            debts=debts,
            channel=charge_channel,
            created_by=actor.user_id,
            now=now,
            validity_seconds=validity,
        )

        # 1. Se apartan las deudas antes de pedir dinero: nunca hay dos cobros
        #    vivos por la misma deuda.
        try:
            self._ledger.reserve_charge(charge, idempotency_key=idempotency_key)
        except IdempotencyKeyUsed as used:
            existing = self._ledger.get_charge(used.charge_id)
            if existing is None:
                raise Conflict("Vuelve a intentar el cobro.", "CHARGE_IN_PROGRESS") from None
            return existing

        # 2. Se crea el cobro en pey. Si falla, las deudas se sueltan.
        try:
            charge = self._request_payment(charge, debts, customer.phone, validity)
        except Exception:
            self._ledger.close_charge(charge, ChargeStatus.CANCELLED)
            raise

        # 3. La referencia de pey queda en el índice 2 para localizar el pago.
        self._ledger.attach_reference(charge)
        return charge

    def get(self, charge_id: str) -> Charge:
        charge = self._ledger.get_charge(charge_id)
        if charge is None:
            raise NotFound("No encontramos ese cobro.", "CHARGE_NOT_FOUND")
        return self._expire_if_due(charge)

    def verify(self, charge_id: str) -> Charge:
        """ "Verificar pago": pregunta a pey y registra por el mismo camino que el webhook."""
        charge = self._ledger.get_charge(charge_id)
        if charge is None:
            raise NotFound("No encontramos ese cobro.", "CHARGE_NOT_FOUND")
        if charge.status is ChargeStatus.PENDING and charge.pey_reference:
            self._verifier().execute(channel=charge.channel, reference=charge.pey_reference)
        return self.get(charge_id)

    def sweep_expired(self) -> int:
        """Barrido de vigencias: vence los cobros pendientes cuya vigencia pasó.

        Sus deudas vuelven a estar abiertas. Devuelve cuántos cobros venció.
        """
        now = self._clock()
        due = [c for c in self._ledger.list_pending_charges() if c.should_expire(now)]
        expired = [self._expire_if_due(charge) for charge in due]
        return sum(1 for charge in expired if charge.status is ChargeStatus.EXPIRED)

    def _existing(self, idempotency_key: str) -> Charge | None:
        charge_id = self._ledger.find_charge_by_idempotency_key(idempotency_key)
        return self._ledger.get_charge(charge_id) if charge_id else None

    def _debts(self, debt_ids: object) -> Sequence[Debt]:
        if (
            not isinstance(debt_ids, list)
            or not debt_ids
            or not all(isinstance(debt_id, str) and debt_id for debt_id in debt_ids)
        ):
            raise ValidationError("Elige al menos una deuda para cobrar.", "NO_DEBTS")
        debts = []
        for debt_id in dict.fromkeys(debt_ids):
            debt = self._ledger.get_debt(debt_id)
            if debt is None:
                raise NotFound("No encontramos una de las deudas.", "DEBT_NOT_FOUND")
            debts.append(self._free_if_charge_is_due(debt))
        return debts

    def _free_if_charge_is_due(self, debt: Debt) -> Debt:
        """Una deuda tomada por un cobro ya vencido vuelve a estar disponible."""
        if debt.status is not DebtStatus.CHARGING or not debt.charge_id:
            return debt
        charge = self._ledger.get_charge(debt.charge_id)
        if charge is None or not charge.should_expire(self._clock()):
            return debt
        self._expire_if_due(charge)
        return self._ledger.get_debt(debt.id) or debt

    def _expire_if_due(self, charge: Charge) -> Charge:
        if not charge.should_expire(self._clock()):
            return charge
        try:
            self._ledger.close_charge(charge, ChargeStatus.EXPIRED)
        except Conflict:
            # Se pagó o venció en este instante por otro camino: manda lo guardado.
            return self._ledger.get_charge(charge.id) or charge
        return charge.closed(ChargeStatus.EXPIRED)

    def _request_payment(
        self, charge: Charge, debts: Sequence[Debt], phone: str, validity: int
    ) -> Charge:
        pey = self._pey()
        metadata = ChargeMetadata(store_id=self._settings.store_id, charge_id=charge.id)
        concept = pey_concept(debts)
        if charge.channel is Channel.QR:
            qr = pey.create_qr(
                amount_cents=charge.amount_cents,
                concept=concept,
                expiration_seconds=validity,
                metadata=metadata,
                bank_account_id=self._settings.bank_account_id(),
            )
            return charge.with_reference(qr.id, qr_string=qr.qr_string)
        if charge.channel is Channel.PUSH:
            push = pey.create_push(
                amount_cents=charge.amount_cents,
                phone_number=phone,
                concept=concept,
                expiration_seconds=validity,
                metadata=metadata,
                bank_account_id=self._settings.bank_account_id(),
            )
            return charge.with_reference(push.transaction_id)
        base = (self._settings.web_url or "").rstrip("/")
        link = pey.create_payment_link(
            amount_cents=charge.amount_cents,
            success_url=f"{base}/pago/listo/",
            back_url=f"{base}/pago/cancelado/",
            metadata=metadata,
        )
        return charge.with_reference(link.id, link_url=link.url)


def _channel(value: object) -> Channel:
    try:
        return Channel(str(value).upper())
    except ValueError:
        raise ValidationError("El canal debe ser QR, PUSH o LINK.", "INVALID_CHANNEL") from None
