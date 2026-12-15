"""Casos de uso de cobros: crear, consultar, vencer y verificar el pago."""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from fiado.application.ports import (
    ChargeMetadata,
    IdempotencyKeyUsed,
    Ledger,
    PaymentGatewayError,
    PeyGateway,
    VerificationUnavailable,
)
from fiado.application.verify_payment import VerifyPeyPayment
from fiado.domain.charges import (
    CUSTOMER_CHANNELS,
    DEFAULT_MIN_PARTIAL_CENTS,
    PAYMENT_GRACE_SECONDS,
    Charge,
    ChargeOrigin,
    ChargeStatus,
    CustomerChargePending,
    Split,
    customer_actor_id,
    new_charge,
    pey_concept,
    require_chargeable_amount,
    same_customer_request,
    split_oldest_first,
    split_whole_debts,
)
from fiado.domain.customers import Customer, ExamplePhonePush, is_seed_phone
from fiado.domain.debts import Debt
from fiado.domain.errors import Conflict, NotFound, ValidationError
from fiado.domain.payments import Channel
from fiado.domain.roles import Actor

QR_VALIDITY_SECONDS = 600
PUSH_VALIDITY_SECONDS = 600
"""El máximo que admite pey para la solicitud al celular no está documentado."""
LINK_VALIDITY_SECONDS = 24 * 60 * 60
"""pey no recibe vigencia para el link: esta es la nuestra."""
MAX_RESERVE_ATTEMPTS = 3
"""Vueltas ante una escritura simultánea sobre las mismas notas: se vuelve a leer."""
SWEEP_BATCH = 25
"""Cobros vencidos que suelta un barrido. Lo que falte queda para el siguiente."""
SWEEP_ROUNDS = 8
"""Lotes que da el proceso programado en una ejecución: hasta 200 cobros vencidos."""
_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


@dataclass(frozen=True, slots=True)
class ChargeSettings:
    store_id: str
    bank_account_id: Callable[[], str | None]
    web_url: str | None = None
    """Dirección HTTPS del sitio, a donde vuelve el cliente tras pagar un link."""
    min_partial_cents: Callable[[], int] = lambda: DEFAULT_MIN_PARTIAL_CENTS
    """Abono mínimo vigente. Cobrar todo lo disponible no tiene mínimo."""
    payment_link_enabled: Callable[[], bool] = lambda: True
    """Si el dueño tiene encendido «Crear un link de pago». Se lee en cada cobro."""
    before_new_charge: Callable[[Channel, Customer], None] = lambda channel, customer: None
    """Reglas de la instalación sobre un cobro nuevo, antes de apartar nada. Si
    lanza un error del dominio, el cobro no se crea."""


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
        channel: object,
        debt_ids: object = None,
        customer_id: object = None,
        amount_cents: object = None,
        idempotency_key: str | None = None,
    ) -> Charge:
        """Crea un cobro por notas completas (`debt_ids`) o por una cantidad del cliente.

        Con `customer_id` y `amount_cents` el monto se aparta primero de la nota
        más vieja: así se cobra todo o solo una parte.
        """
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
                "Por ahora no se pueden crear links de pago. Cobra con código o al celular.",
                "CHANNEL_UNAVAILABLE",
            )
        if charge_channel is Channel.LINK and not self._settings.payment_link_enabled():
            raise Conflict(
                "El link de pago está apagado. El dueño puede encenderlo en Cuenta.",
                "CHANNEL_UNAVAILABLE",
            )
        by_amount = debt_ids is None
        if by_amount == (customer_id is None and amount_cents is None):
            raise ValidationError(
                "Indica las notas a cobrar, o el cliente y la cantidad.", "INVALID_CHARGE_TARGET"
            )
        # Lo que apartó un cobro ya vencido vuelve a estar disponible antes de repartir.
        self.sweep_expired()

        def split() -> tuple[Customer, Sequence[Debt], Split]:
            if by_amount:
                return self._split_amount(customer_id, amount_cents, charge_channel)
            return self._split_debts(debt_ids)

        return self._reserve_and_request(
            split,
            channel=charge_channel,
            created_by=actor.user_id,
            created_by_label=actor.label,
            origin=ChargeOrigin.COUNTER,
            idempotency_key=idempotency_key,
        )

    def create_for_customer(
        self,
        customer_id: str,
        *,
        channel: object,
        amount_cents: object = None,
        everything: bool = False,
        idempotency_key: str | None = None,
        before_new: Callable[[], None] = lambda: None,
    ) -> Charge:
        """El cobro que el cliente crea desde Mi cuenta: todo lo disponible o una cantidad.

        Solo puede tener uno en curso. Pedir otra vez lo mismo devuelve el que
        ya tiene; pedir algo distinto falla con `CHARGE_PENDING` y ese cobro.
        `before_new` corre justo antes de crear uno nuevo: ahí van los límites,
        que no cuentan un doble toque.
        """
        if idempotency_key is not None and not _IDEMPOTENCY_KEY.fullmatch(idempotency_key):
            raise ValidationError(
                "La clave de idempotencia no es válida.", "INVALID_IDEMPOTENCY_KEY"
            )
        charge_channel = _channel(channel)
        if charge_channel not in CUSTOMER_CHANNELS:
            raise ValidationError(
                "Elige pagar con solicitud a tu celular o con código QR.", "INVALID_CHANNEL"
            )
        if everything == (amount_cents is not None):
            raise ValidationError("Indica una cantidad o que pagas todo.", "INVALID_CHARGE_TARGET")
        if not everything and type(amount_cents) is not int:
            raise ValidationError("El monto debe ser mayor a cero.", "INVALID_AMOUNT")
        wanted = None if everything else amount_cents

        if idempotency_key and (existing := self._existing(idempotency_key)):
            if existing.customer_id != customer_id:
                raise ValidationError(
                    "La clave de idempotencia no es válida.", "INVALID_IDEMPOTENCY_KEY"
                )
            return existing
        if in_course := self._own_pending(customer_id):
            if same_customer_request(in_course, channel=charge_channel, amount_cents=wanted):
                return in_course
            raise CustomerChargePending(in_course)

        # Ruta pública: solo se sueltan los cobros vencidos de este cliente.
        self.expire_due_of(customer_id)
        before_new()

        def split() -> tuple[Customer, Sequence[Debt], Split]:
            customer = self._customer(customer_id)
            amount = customer.available_cents if everything else amount_cents
            if everything and amount <= 0:
                raise Conflict(
                    "El cliente no tiene nada disponible para cobrar.", "NOTHING_AVAILABLE"
                )
            return self._split_amount(customer_id, amount, charge_channel)

        try:
            return self._reserve_and_request(
                split,
                channel=charge_channel,
                created_by=customer_actor_id(customer_id),
                origin=ChargeOrigin.CUSTOMER,
                idempotency_key=idempotency_key,
            )
        except CustomerChargePending:
            # Otra pestaña creó su cobro en este instante: se muestra ese.
            raise CustomerChargePending(self._own_pending(customer_id)) from None

    def create_for_payday(
        self,
        customer_id: str,
        *,
        created_by: str,
        validity_seconds: int | None = None,
    ) -> Charge:
        """La solicitud al celular por todo lo disponible del cliente en su día de pago.

        La crea el proceso programado (`system:payday`) o alguien de la tienda
        con «Mandar el cobro ahora».
        """
        self.sweep_expired()

        def split() -> tuple[Customer, Sequence[Debt], Split]:
            customer = self._customer(customer_id)
            if customer.available_cents <= 0:
                raise Conflict(
                    "El cliente no tiene nada disponible para cobrar.", "NOTHING_AVAILABLE"
                )
            return self._split_amount(customer_id, customer.available_cents, Channel.PUSH)

        return self._reserve_and_request(
            split,
            channel=Channel.PUSH,
            created_by=created_by,
            origin=ChargeOrigin.PAYDAY,
            idempotency_key=None,
            validity_seconds=validity_seconds,
        )

    def _own_pending(self, customer_id: str) -> Charge | None:
        """El cobro en curso que el cliente creó. Si ya venció, se suelta aquí mismo."""
        customer = self._customer(customer_id)
        if not customer.customer_charge_id:
            return None
        charge = self._ledger.get_charge(customer.customer_charge_id)
        if charge is None:
            return None
        charge = self._expire_if_due(charge)
        return charge if charge.status is ChargeStatus.PENDING else None

    def _reserve_and_request(
        self,
        split_now: Callable[[], tuple[Customer, Sequence[Debt], Split]],
        *,
        channel: Channel,
        created_by: str,
        origin: ChargeOrigin,
        idempotency_key: str | None,
        validity_seconds: int | None = None,
        created_by_label: str | None = None,
    ) -> Charge:
        validity = (
            validity_seconds
            or {
                Channel.QR: QR_VALIDITY_SECONDS,
                Channel.PUSH: PUSH_VALIDITY_SECONDS,
                Channel.LINK: LINK_VALIDITY_SECONDS,
            }[channel]
        )

        # 1. Apartar antes de pedir dinero: un peso nunca entra en dos cobros.
        #    Si otra escritura cambió las notas, se vuelve a leer y se reintenta.
        for attempt in range(MAX_RESERVE_ATTEMPTS):
            customer, debts, split = split_now()
            if channel is Channel.PUSH and is_seed_phone(customer.phone):
                # Candado de todos los caminos (mostrador, «Hoy cobran», Mi cuenta y el
                # proceso del día de pago): antes de apartar nada y de llamar a pey.
                raise ExamplePhonePush()
            if attempt == 0:
                self._settings.before_new_charge(channel, customer)
            charge = new_charge(
                charge_id=self._new_id(),
                customer=customer,
                split=split,
                channel=channel,
                created_by=created_by,
                now=self._clock(),
                validity_seconds=validity,
                origin=origin,
                created_by_label=created_by_label,
            )
            try:
                self._ledger.reserve_charge(charge, idempotency_key=idempotency_key)
                break
            except IdempotencyKeyUsed as used:
                existing = self._ledger.get_charge(used.charge_id)
                if existing is None:
                    raise Conflict("Vuelve a intentar el cobro.", "CHARGE_IN_PROGRESS") from None
                return existing
            except CustomerChargePending:
                raise
            except Conflict:
                if attempt == MAX_RESERVE_ATTEMPTS - 1:
                    raise

        # 2. Se crea el cobro en pey. Si falla, se suelta lo apartado.
        charged = [debt for debt in debts if debt.id in charge.debt_ids]
        try:
            charge = self._request_payment(charge, charged, customer.phone, validity)
        except Exception:
            self._ledger.close_charge(charge, ChargeStatus.CANCELLED)
            raise

        # 3. La referencia de pey queda en el índice 2 para localizar el pago.
        self._ledger.attach_reference(charge)
        return charge

    def cancel(self, charge_id: str) -> Charge:
        """Cancela un cobro pendiente y suelta lo apartado. Repetirlo no cambia nada.

        Si el cliente paga después con ese código, el pago llega a «Por revisar».
        """
        charge = self._ledger.get_charge(charge_id)
        if charge is None:
            raise NotFound("No encontramos ese cobro.", "CHARGE_NOT_FOUND")
        if charge.status is ChargeStatus.CANCELLED:
            return charge
        cancelled = charge.closed(ChargeStatus.CANCELLED)
        self._ledger.close_charge(charge, ChargeStatus.CANCELLED)
        return cancelled

    def pending_of(self, customer_id: str) -> Sequence[Charge]:
        """Los cobros en curso de un cliente, leídos del índice de pendientes."""
        now = self._clock()
        return [
            charge
            for charge in self._ledger.list_pending_charges()
            if charge.customer_id == customer_id and not charge.should_expire(now)
        ]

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
            try:
                self._verifier().execute(channel=charge.channel, reference=charge.pey_reference)
            except VerificationUnavailable:
                raise
            except PaymentGatewayError as error:
                # Consultar no cambia nada: el cobro sigue pendiente y el aviso lo salda.
                raise VerificationUnavailable(error) from error
        return self.get(charge_id)

    def sweep_expired(self) -> int:
        """Barrido de vigencias: suelta los cobros pendientes cuya vigencia pasó.

        Lee solo los pendientes que ya vencieron, por su índice, y un lote
        acotado por llamada. Devuelve cuántos cobros venció.
        """
        now = self._clock()
        due = self._ledger.list_pending_charges(
            valid_until_at_most=now - PAYMENT_GRACE_SECONDS - 1, limit=SWEEP_BATCH
        )
        expired = [self._expire_if_due(charge) for charge in due]
        return sum(1 for charge in expired if charge.status is ChargeStatus.EXPIRED)

    def sweep_all_expired(self, *, max_batches: int = SWEEP_ROUNDS) -> int:
        """El barrido del proceso programado: lotes hasta que no quede nada vencido.

        Cada lote lee solo los pendientes ya vencidos, por su índice. Con un tope
        de lotes por ejecución; lo que falte lo suelta la siguiente.
        """
        total = 0
        for _ in range(max_batches):
            expired = self.sweep_expired()
            total += expired
            if expired == 0:
                break
        return total

    def expire_due_of(self, customer_id: str) -> int:
        """Suelta solo los cobros vencidos de un cliente. Es lo que usan las rutas públicas.

        Quien entra con su enlace nunca cambia cobros de otros clientes. Si el
        cliente no tiene nada apartado no hay nada que soltar y no se lee nada.
        Devuelve cuántos cobros venció.
        """
        customer = self._ledger.get_customer(customer_id)
        if customer is None or customer.reserved_cents <= 0:
            return 0
        now = self._clock()
        due = self._ledger.list_pending_charges(valid_until_at_most=now - PAYMENT_GRACE_SECONDS - 1)
        expired = [self._expire_if_due(c) for c in due if c.customer_id == customer_id]
        return sum(1 for charge in expired if charge.status is ChargeStatus.EXPIRED)

    def _existing(self, idempotency_key: str) -> Charge | None:
        charge_id = self._ledger.find_charge_by_idempotency_key(idempotency_key)
        return self._ledger.get_charge(charge_id) if charge_id else None

    def _customer(self, customer_id: object) -> Customer:
        customer = self._ledger.get_customer(customer_id) if isinstance(customer_id, str) else None
        if customer is None:
            raise NotFound("No encontramos a ese cliente.", "CUSTOMER_NOT_FOUND")
        return customer

    def _split_amount(
        self, customer_id: object, amount_cents: object, channel: Channel
    ) -> tuple[Customer, Sequence[Debt], Split]:
        customer = self._customer(customer_id)
        amount = require_chargeable_amount(
            amount_cents,
            customer=customer,
            channel=channel,
            min_partial_cents=self._settings.min_partial_cents(),
        )
        debts = self._ledger.list_open_debts(customer.id)
        return customer, debts, split_oldest_first(debts, amount)

    def _split_debts(self, debt_ids: object) -> tuple[Customer, Sequence[Debt], Split]:
        if (
            not isinstance(debt_ids, list)
            or not debt_ids
            or not all(isinstance(debt_id, str) and debt_id for debt_id in debt_ids)
        ):
            raise ValidationError("Elige al menos una nota para cobrar.", "NO_DEBTS")
        debts = []
        for debt_id in dict.fromkeys(debt_ids):
            debt = self._ledger.get_debt(debt_id)
            if debt is None:
                raise NotFound("No encontramos una de las notas.", "DEBT_NOT_FOUND")
            debts.append(debt)
        customer = self._customer(debts[0].customer_id)
        return customer, debts, split_whole_debts(customer, debts)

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
        concept = pey_concept(charge, debts)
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
