"""La decisión central: qué hacer con un pago que avisa pey.

Un pago solo tiene efecto si corresponde a un cobro de este negocio, de esta
llave y por el monto exacto. Si el cobro sigue pendiente, lo salda. Si ya venció,
se canceló o ya estaba pagado, el pago se aplica a las notas más viejas del
cliente cuando su saldo disponible alcanza. Todo lo demás se guarda y va a la
bandeja de excepciones: el dinero ya está en la cuenta y el dueño decide qué hacer.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum

from fiado.domain.charges import Allocation, Charge, ChargeStatus, split_oldest_first
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt
from fiado.domain.errors import Conflict
from fiado.domain.payments import PaymentNotification


class ExceptionReason(StrEnum):
    """Motivos por los que algo va a la bandeja de excepciones."""

    SECOND_PAYMENT = "SECOND_PAYMENT"
    """Otro pago para un cobro ya pagado que no se pudo aplicar a las notas del cliente."""
    OVERPAYMENT = "OVERPAYMENT"
    """Pago tardío o adicional mayor a lo que el cliente tiene disponible. No toca notas."""
    AMOUNT_MISMATCH = "AMOUNT_MISMATCH"
    """El monto recibido no es el del cobro. El cobro sigue pendiente."""
    NO_ACTIVE_CHARGE = "NO_ACTIVE_CHARGE"
    """Pago sin cobro al cual aplicarlo: no existe, o venció y no se pudo aplicar al cliente."""
    FOREIGN_API_KEY = "FOREIGN_API_KEY"
    """El aviso trae un apiKeyId que no es el de la instalación."""
    STORE_MISMATCH = "STORE_MISMATCH"
    """La metadata del pago trae un storeId distinto al de la instalación."""
    MALFORMED_EVENT = "MALFORMED_EVENT"
    """Evento con firma válida cuyo contenido no se pudo interpretar."""
    SETTLEMENT_CONFLICT = "SETTLEMENT_CONFLICT"
    """El pago era aplicable, pero las notas cambiaron en cada intento de escribirlo.
    Se guardó sin tocar notas; el dueño puede reintentar aplicarlo."""


@dataclass(frozen=True, slots=True)
class Settle:
    """El pago salda el cobro con las notas que el cobro tiene apartadas."""

    charge: Charge
    late: bool = False
    """Llegó después de la vigencia, pero el cobro aún no se había soltado."""


@dataclass(frozen=True, slots=True)
class ApplyToBalance:
    """El cobro ya no está pendiente: el pago va a las notas del cliente, si alcanza."""

    charge: Charge
    additional: bool
    """Pago adicional (el cobro ya estaba pagado). Si no, pago tardío."""


@dataclass(frozen=True, slots=True)
class BalanceApplication:
    """Un pago tardío o adicional repartido entre las notas más viejas del cliente."""

    charge: Charge
    additional: bool
    allocations: tuple[Allocation, ...]


@dataclass(frozen=True, slots=True)
class Reject:
    """El pago se guarda sin tocar deudas y se abre una excepción."""

    reason: ExceptionReason
    detail: str
    """Texto corto para quien revisa la bandeja. Sin datos personales."""
    charge_id: str | None = None


def decide(
    payment: PaymentNotification,
    charge: Charge | None,
    *,
    store_id: str,
    api_key_id: str | None,
    now: int,
) -> Settle | ApplyToBalance | Reject:
    """Decide el efecto de un pago nuevo. `charge` es el cobro localizado, si existe.

    Los pagos repetidos (mismo `transactionId`) no llegan aquí con efecto: la
    escritura condicional del pago los descarta.
    """
    charge_id = charge.id if charge else payment.charge_id
    if payment.store_id is not None and payment.store_id != store_id:
        return Reject(
            ExceptionReason.STORE_MISMATCH,
            f"La metadata trae storeId {payment.store_id!r} y la instalación es {store_id!r}",
            charge_id,
        )
    if api_key_id and payment.api_key_id and payment.api_key_id != api_key_id:
        return Reject(
            ExceptionReason.FOREIGN_API_KEY,
            "El aviso viene de una llave de pey que no es la de esta instalación",
            charge_id,
        )
    if charge is None:
        return Reject(
            ExceptionReason.NO_ACTIVE_CHARGE, "No existe un cobro para este pago", charge_id
        )
    if payment.amount_cents != charge.amount_cents:
        # Gana sobre el pago tardío: un monto distinto nunca se aplica solo.
        return Reject(
            ExceptionReason.AMOUNT_MISMATCH,
            f"Se esperaban {charge.amount_cents} centavos y llegaron {payment.amount_cents}",
            charge.id,
        )
    if charge.status is ChargeStatus.PAID:
        return ApplyToBalance(charge, additional=True)
    if charge.status is ChargeStatus.PENDING:
        paid_at = payment.date_paid_seconds or now
        return Settle(charge, late=not charge.accepts_payment(paid_at))
    return ApplyToBalance(charge, additional=False)


def apply_to_balance(
    decision: ApplyToBalance,
    payment: PaymentNotification,
    customer: Customer | None,
    open_debts: Sequence[Debt],
) -> BalanceApplication | Reject:
    """Reparte un pago tardío o adicional entre las notas del cliente, todo o nada.

    Va de la nota más vieja a la más nueva, solo sobre lo disponible: lo que
    otro cobro vigente tiene apartado no se toca. Si no alcanza, o harían falta
    más de 20 notas, no se reparte nada y el pago va a «Por revisar».
    """
    charge = decision.charge
    fallback = (
        ExceptionReason.SECOND_PAYMENT if decision.additional else ExceptionReason.NO_ACTIVE_CHARGE
    )
    what = "ya estaba pagado" if decision.additional else "ya no estaba vigente"
    if customer is None:
        return Reject(fallback, f"El cobro {what} y no se encontró a su cliente", charge.id)
    if customer.available_cents < payment.amount_cents:
        return Reject(
            ExceptionReason.OVERPAYMENT,
            f"El cobro {what} y el pago es mayor a lo que el cliente tiene disponible",
            charge.id,
        )
    try:
        split = split_oldest_first(open_debts, payment.amount_cents)
    except Conflict:
        return Reject(
            ExceptionReason.OVERPAYMENT,
            f"El cobro {what} y el pago es mayor a lo que el cliente tiene disponible",
            charge.id,
        )
    if split.truncated:
        return Reject(
            fallback, f"El cobro {what} y aplicar el pago necesita más de 20 notas", charge.id
        )
    return BalanceApplication(charge, decision.additional, split.allocations)
