"""Cobros: una solicitud de pago por una o varias deudas completas de un cliente."""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from enum import StrEnum

from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, DebtStatus
from fiado.domain.errors import Conflict, ValidationError
from fiado.domain.payments import Channel

MAX_DEBTS_PER_CHARGE = 20
"""Cada deuda es una operación de la transacción que salda; DynamoDB admite 100."""
PAYMENT_GRACE_SECONDS = 120
"""Margen tras `valid_until` para un pago autorizado justo antes de vencer."""
MAX_PEY_CONCEPT_LENGTH = 40


class ChargeStatus(StrEnum):
    PENDING = "PENDING"
    PAID = "PAID"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"


@dataclass(frozen=True, slots=True)
class Charge:
    id: str
    customer_id: str
    debt_ids: tuple[str, ...]
    amount_cents: int
    channel: Channel
    created_by: str
    created_at: int
    valid_until: int
    """Vigencia del cobro. No es el TTL de la tabla."""
    status: ChargeStatus = ChargeStatus.PENDING
    pey_reference: str | None = None
    """Id del QR, transactionId de la solicitud al celular o id del link."""
    qr_string: str | None = None
    link_url: str | None = None
    paid_at: int | None = None
    transaction_id: str | None = None
    """El pago que lo saldó."""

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

    def paid(self, *, transaction_id: str, at: int) -> "Charge":
        if self.status is not ChargeStatus.PENDING:
            raise Conflict("El cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        return replace(self, status=ChargeStatus.PAID, paid_at=at, transaction_id=transaction_id)

    def closed(self, status: ChargeStatus) -> "Charge":
        """Vence o se cancela sin pago. Sus deudas vuelven a quedar abiertas."""
        if status not in (ChargeStatus.EXPIRED, ChargeStatus.CANCELLED):
            raise ValueError("Un cobro sin pago solo vence o se cancela")
        if self.status is not ChargeStatus.PENDING:
            raise Conflict("El cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        return replace(self, status=status)


def new_charge(
    *,
    charge_id: str,
    customer: Customer,
    debts: Sequence[Debt],
    channel: Channel,
    created_by: str,
    now: int,
    validity_seconds: int,
) -> Charge:
    """Un cobro cubre deudas completas y abiertas de un solo cliente. Sin pagos parciales."""
    if not debts:
        raise ValidationError("Elige al menos una deuda para cobrar.", "NO_DEBTS")
    if len(debts) > MAX_DEBTS_PER_CHARGE:
        raise ValidationError(
            f"Un cobro admite hasta {MAX_DEBTS_PER_CHARGE} deudas.", "TOO_MANY_DEBTS"
        )
    if len({debt.id for debt in debts}) != len(debts):
        raise ValidationError("Hay una deuda repetida en el cobro.", "DUPLICATE_DEBT")
    for debt in debts:
        if debt.customer_id != customer.id:
            raise ValidationError(
                "Todas las deudas deben ser del mismo cliente.", "DEBT_OF_ANOTHER_CUSTOMER"
            )
        if debt.status is not DebtStatus.OPEN:
            raise Conflict("Una de las deudas ya se está cobrando o está cerrada.", "DEBT_NOT_OPEN")
    return Charge(
        id=charge_id,
        customer_id=customer.id,
        debt_ids=tuple(debt.id for debt in debts),
        amount_cents=sum(debt.amount_cents for debt in debts),
        channel=channel,
        created_by=created_by,
        created_at=now,
        valid_until=now + validity_seconds,
    )


def pey_concept(debts: Sequence[Debt]) -> str:
    """Concepto que ve el cliente en su banco. No lleva su nombre ni su celular."""
    if len(debts) == 1:
        return debts[0].concept[:MAX_PEY_CONCEPT_LENGTH].strip()
    return f"Fiado ({len(debts)} notas)"
