"""Cobros: una cantidad apartada sobre notas concretas de un cliente.

Un cobro puede cubrir todo lo disponible o solo una parte (un abono). Lo que
aparta deja de estar disponible para otros cobros hasta que se paga, vence o
se cancela.
"""

import string
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, replace
from enum import StrEnum

from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.errors import Conflict, ValidationError
from fiado.domain.payments import Channel

MAX_ALLOCATIONS = 20
"""Cada nota es una operación de la transacción que salda; DynamoDB admite 100."""
PAYMENT_GRACE_SECONDS = 120
"""Margen tras `valid_until` para un pago autorizado justo antes de vencer."""
MAX_PEY_CONCEPT_LENGTH = 40
"""Máximo que pey documenta para el concepto de un QR; se usa igual en la solicitud al celular."""
DEFAULT_PEY_CONCEPT = "Fiado"
_BANK_SAFE = frozenset(string.ascii_letters + string.digits + " .,-")
DEFAULT_MIN_PARTIAL_CENTS = 1_000
"""Abono mínimo ($10.00). Pagar todo lo disponible no tiene mínimo."""
MAX_PUSH_CENTS = 100_000_000
"""Tope de pey para una solicitud al celular ($1,000,000.00)."""


class ChargeStatus(StrEnum):
    PENDING = "PENDING"
    PAID = "PAID"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"


class ChargeOrigin(StrEnum):
    COUNTER = "COUNTER"
    """Lo creó el personal de la tienda."""
    CUSTOMER = "CUSTOMER"
    """Lo creó el cliente desde Mi cuenta."""
    PAYDAY = "PAYDAY"
    """Salió por su día de pago."""


class ChargeKind(StrEnum):
    FULL = "FULL"
    """Cubre todo lo disponible del cliente al crearse."""
    PARTIAL = "PARTIAL"
    """Un abono."""


@dataclass(frozen=True, slots=True)
class Allocation:
    """Centavos que un cobro aparta de una nota."""

    debt_id: str
    cents: int


@dataclass(frozen=True, slots=True)
class Charge:
    id: str
    customer_id: str
    allocations: tuple[Allocation, ...]
    amount_cents: int
    channel: Channel
    created_by: str
    """El usuario, `customer:<id>` o `system:payday`."""
    created_at: int
    valid_until: int
    """Vigencia del cobro. No es el TTL de la tabla."""
    origin: ChargeOrigin = ChargeOrigin.COUNTER
    kind: ChargeKind = ChargeKind.FULL
    truncated: bool = False
    """Hacían falta más de 20 notas: el cobro cubre solo las 20 más viejas."""
    status: ChargeStatus = ChargeStatus.PENDING
    pey_reference: str | None = None
    """Id del QR, transactionId de la solicitud al celular o id del link."""
    qr_string: str | None = None
    link_url: str | None = None
    paid_at: int | None = None
    transaction_id: str | None = None
    """El pago que lo saldó."""
    receipt_id: str | None = None
    """El comprobante de ese pago."""
    created_by_label: str | None = None
    """Cómo se nombra a quien lo creó en la tienda. Sin valor si lo creó el
    cliente o el día de pago."""

    @property
    def debt_ids(self) -> tuple[str, ...]:
        return tuple(allocation.debt_id for allocation in self.allocations)

    def is_past_due(self, at: int) -> bool:
        return at > self.valid_until + PAYMENT_GRACE_SECONDS

    def accepts_payment(self, at: int) -> bool:
        return self.status is ChargeStatus.PENDING and not self.is_past_due(at)

    def should_expire(self, at: int) -> bool:
        return self.status is ChargeStatus.PENDING and self.is_past_due(at)

    def with_reference(
        self, reference: str, *, qr_string: str | None = None, link_url: str | None = None
    ) -> "Charge":
        return replace(self, pey_reference=reference, qr_string=qr_string, link_url=link_url)

    def paid(self, *, transaction_id: str, at: int, receipt_id: str | None = None) -> "Charge":
        if self.status is not ChargeStatus.PENDING:
            raise Conflict("El cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        return replace(
            self,
            status=ChargeStatus.PAID,
            paid_at=at,
            transaction_id=transaction_id,
            receipt_id=receipt_id,
        )

    def closed(self, status: ChargeStatus) -> "Charge":
        """Vence o se cancela sin pago. Lo que apartó vuelve a estar disponible."""
        if status not in (ChargeStatus.EXPIRED, ChargeStatus.CANCELLED):
            raise ValueError("Un cobro sin pago solo vence o se cancela")
        if self.status is not ChargeStatus.PENDING:
            raise Conflict("El cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        return replace(self, status=status)


class CustomerChargePending(Conflict):
    """El cliente ya tiene un cobro suyo en curso. Lleva ese cobro para mostrarlo."""

    code = "CHARGE_PENDING"

    def __init__(self, charge: "Charge | None" = None) -> None:
        super().__init__("Ya tienes un pago en curso. Termínalo o cancélalo para hacer otro.")
        self.charge = charge


CUSTOMER_CHANNELS = (Channel.PUSH, Channel.QR)
"""Canales que el cliente puede elegir desde Mi cuenta. El link queda fuera."""


def customer_actor_id(customer_id: str) -> str:
    """Quién creó un cobro hecho desde Mi cuenta."""
    return f"customer:{customer_id}"


def same_customer_request(charge: Charge, *, channel: Channel, amount_cents: int | None) -> bool:
    """El cliente volvió a pedir lo mismo que ya tiene en curso.

    `amount_cents` en `None` es «todo»: coincide con un cobro que cubrió todo
    lo disponible.
    """
    if charge.channel is not channel:
        return False
    if amount_cents is None:
        return charge.kind is ChargeKind.FULL
    return charge.amount_cents == amount_cents


@dataclass(frozen=True, slots=True)
class Split:
    """Cómo se reparte un monto entre notas."""

    allocations: tuple[Allocation, ...]
    truncated: bool = False

    @property
    def total_cents(self) -> int:
        return sum(allocation.cents for allocation in self.allocations)


def split_oldest_first(debts: Sequence[Debt], amount_cents: int) -> Split:
    """Reparte `amount_cents` entre lo disponible de las notas, de la más vieja a la más nueva.

    Si hacen falta más de 20 notas, cubre las 20 más viejas y lo indica: el
    total repartido es entonces menor al pedido.
    """
    allocations: list[Allocation] = []
    left = amount_cents
    for debt in sorted(debts, key=lambda debt: (debt.created_at, debt.id)):
        if left <= 0:
            break
        take = min(debt.available_cents, left)
        if take <= 0:
            continue
        if len(allocations) == MAX_ALLOCATIONS:
            return Split(tuple(allocations), truncated=True)
        allocations.append(Allocation(debt.id, take))
        left -= take
    if left > 0:
        raise Conflict(
            "El cliente ya no tiene esa cantidad disponible para cobrar.", "AMOUNT_NOT_AVAILABLE"
        )
    return Split(tuple(allocations))


def split_whole_debts(customer: Customer, debts: Sequence[Debt]) -> Split:
    """Aparta todo lo disponible de las notas elegidas."""
    if not debts:
        raise ValidationError("Elige al menos una nota para cobrar.", "NO_DEBTS")
    if len(debts) > MAX_ALLOCATIONS:
        raise ValidationError(f"Un cobro admite hasta {MAX_ALLOCATIONS} notas.", "TOO_MANY_DEBTS")
    if len({debt.id for debt in debts}) != len(debts):
        raise ValidationError("Hay una nota repetida en el cobro.", "DUPLICATE_DEBT")
    for debt in debts:
        if debt.customer_id != customer.id:
            raise ValidationError(
                "Todas las notas deben ser del mismo cliente.", "DEBT_OF_ANOTHER_CUSTOMER"
            )
        if debt.in_dispute:
            raise Conflict(
                "El cliente no reconoce una de esas notas. No entra en cobros mientras se revisa.",
                "DEBT_DISPUTED",
            )
        if debt.available_cents <= 0:
            raise Conflict("Una de las notas ya se está cobrando o está cerrada.", "DEBT_NOT_OPEN")
    return Split(tuple(Allocation(debt.id, debt.available_cents) for debt in debts))


def require_chargeable_amount(
    amount_cents: object,
    *,
    customer: Customer,
    channel: Channel,
    min_partial_cents: int = DEFAULT_MIN_PARTIAL_CENTS,
) -> int:
    """Valida el monto de un cobro por cantidad: entre el mínimo de abono y lo disponible."""
    if type(amount_cents) is not int or amount_cents <= 0:
        raise ValidationError("El monto debe ser mayor a cero.", "INVALID_AMOUNT")
    available = customer.available_cents
    if available <= 0:
        raise Conflict("El cliente no tiene nada disponible para cobrar.", "NOTHING_AVAILABLE")
    if amount_cents > available:
        raise ValidationError(
            "El monto es mayor a lo que se le puede cobrar ahora.", "AMOUNT_ABOVE_AVAILABLE"
        )
    if amount_cents < available and amount_cents < min_partial_cents:
        raise ValidationError("El abono es menor al mínimo.", "AMOUNT_BELOW_MINIMUM")
    require_channel_limit(amount_cents, channel)
    return amount_cents


def require_channel_limit(amount_cents: int, channel: Channel) -> None:
    if channel is Channel.PUSH and amount_cents > MAX_PUSH_CENTS:
        raise ValidationError(
            "La solicitud al celular admite hasta $1,000,000.00.", "AMOUNT_ABOVE_CHANNEL_LIMIT"
        )


def new_charge(
    *,
    charge_id: str,
    customer: Customer,
    split: Split,
    channel: Channel,
    created_by: str,
    now: int,
    validity_seconds: int,
    origin: ChargeOrigin = ChargeOrigin.COUNTER,
    created_by_label: str | None = None,
) -> Charge:
    """Un cobro de un solo cliente por lo que aparta su reparto."""
    amount = split.total_cents
    if amount <= 0:
        raise Conflict("El cliente no tiene nada disponible para cobrar.", "NOTHING_AVAILABLE")
    require_channel_limit(amount, channel)
    return Charge(
        id=charge_id,
        customer_id=customer.id,
        allocations=split.allocations,
        amount_cents=amount,
        channel=channel,
        created_by=created_by,
        created_at=now,
        valid_until=now + validity_seconds,
        origin=origin,
        kind=ChargeKind.FULL if amount >= customer.available_cents else ChargeKind.PARTIAL,
        created_by_label=created_by_label,
        truncated=split.truncated,
    )


def pey_concept(charge: Charge, debts: Sequence[Debt]) -> str:
    """Concepto que ve el cliente en su banco. No lleva su nombre ni su celular.

    Sale ya en ASCII: en la app la nota conserva sus acentos.
    """
    if charge.kind is ChargeKind.PARTIAL and not _covers_whole_notes(charge, debts):
        return "Abono a fiado"
    if len(debts) == 1:
        return bank_safe_concept(debts[0].concept)
    return bank_safe_concept(f"Fiado {len(debts)} notas")


def bank_safe_concept(concept: str) -> str:
    """El concepto como se manda a pey: sin acentos ni signos, y hasta 40 caracteres.

    Hay bancos que rechazan el cobro CoDi si el concepto lleva acento. Se quitan
    las marcas (á -> a, ñ -> n), se descarta lo que no sea letra, número, espacio,
    punto, coma o guion, y se recorta al máximo que documenta pey. Si no queda
    nada, dice «Fiado».
    """
    plain = "".join(
        letter
        for letter in unicodedata.normalize("NFKD", concept)
        if not unicodedata.combining(letter)
    )
    kept = "".join(letter if letter in _BANK_SAFE else " " for letter in plain)
    clean = " ".join(kept.split())[:MAX_PEY_CONCEPT_LENGTH].strip()
    return clean or DEFAULT_PEY_CONCEPT


def _covers_whole_notes(charge: Charge, debts: Sequence[Debt]) -> bool:
    amounts = {debt.id: debt.amount_cents for debt in debts}
    return all(amounts.get(a.debt_id) == a.cents for a in charge.allocations)
