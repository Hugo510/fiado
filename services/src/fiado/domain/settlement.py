"""La decisión central: qué hacer con un pago que avisa pey.

Un pago solo tiene efecto si corresponde a un cobro pendiente, de este negocio,
de esta llave y por el monto exacto. Todo lo demás se guarda y va a la bandeja
de excepciones: el dinero ya está en la cuenta y el dueño decide qué hacer.
"""

from dataclasses import dataclass
from enum import StrEnum

from fiado.domain.charges import Charge, ChargeStatus
from fiado.domain.payments import PaymentNotification


class ExceptionReason(StrEnum):
    """Motivos por los que algo va a la bandeja de excepciones."""

    SECOND_PAYMENT = "SECOND_PAYMENT"
    """Otro pago para un cobro que ya estaba pagado. Ninguna deuda cambia."""
    AMOUNT_MISMATCH = "AMOUNT_MISMATCH"
    """El monto recibido no es el del cobro. El cobro sigue pendiente."""
    NO_ACTIVE_CHARGE = "NO_ACTIVE_CHARGE"
    """Pago sin cobro vigente: el cobro no existe, venció o se canceló."""
    FOREIGN_API_KEY = "FOREIGN_API_KEY"
    """El aviso trae un apiKeyId que no es el de la instalación."""
    STORE_MISMATCH = "STORE_MISMATCH"
    """La metadata del pago trae un storeId distinto al de la instalación."""
    MALFORMED_EVENT = "MALFORMED_EVENT"
    """Evento con firma válida cuyo contenido no se pudo interpretar."""


@dataclass(frozen=True, slots=True)
class Settle:
    """El pago salda el cobro: cobro y deudas pasan a PAID y baja el saldo."""

    charge: Charge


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
) -> Settle | Reject:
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
    if charge.status is ChargeStatus.PAID:
        return Reject(
            ExceptionReason.SECOND_PAYMENT, "El cobro ya estaba pagado con otro pago", charge.id
        )
    paid_at = payment.date_paid_seconds or now
    if not charge.accepts_payment(paid_at):
        state = "venció" if charge.status is not ChargeStatus.CANCELLED else "se canceló"
        return Reject(ExceptionReason.NO_ACTIVE_CHARGE, f"El cobro ya {state}", charge.id)
    if payment.amount_cents != charge.amount_cents:
        return Reject(
            ExceptionReason.AMOUNT_MISMATCH,
            f"Se esperaban {charge.amount_cents} centavos y llegaron {payment.amount_cents}",
            charge.id,
        )
    return Settle(charge)
