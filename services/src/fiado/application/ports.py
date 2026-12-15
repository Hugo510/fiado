"""Puertos: lo que los casos de uso necesitan del mundo exterior."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol

from fiado.domain.charges import Charge, ChargeStatus
from fiado.domain.customers import Customer
from fiado.domain.debts import Debt, DisputeReason, ForgiveReason
from fiado.domain.payday import Payday, PayRun, RunResult
from fiado.domain.payments import PaymentNotification
from fiado.domain.receipts import Receipt
from fiado.domain.settings import StoreSettings
from fiado.domain.settlement import ExceptionReason
from fiado.domain.stores import BankAccount, CodiStatus, Entity, Store

__all__ = ["ExceptionReason"]  # se define en el dominio; aquí solo se reexporta


class InvalidSignature(Exception):
    """La firma del webhook no corresponde al cuerpo recibido."""


class SignatureVerifier(Protocol):
    def verify(self, body: bytes, headers: Mapping[str, str]) -> None:
        """Lanza `InvalidSignature` si la firma o la marca de tiempo no son válidas."""


class PaymentSource(StrEnum):
    WEBHOOK = "WEBHOOK"
    RECONCILIATION = "RECONCILIATION"
    DEMO = "DEMO"
    """Pago simulado de la tienda de demostración. No existe en ningún otro despliegue."""


class DemoSourceNotAllowed(RuntimeError):
    """Se intentó registrar un pago de demostración fuera de la tienda de demostración."""


@dataclass(frozen=True, slots=True)
class Delivery:
    """Una entrega de webhook, identificada por su encabezado `webhook-id`."""

    id: str
    event_type: str


@dataclass(frozen=True, slots=True)
class ExceptionNote:
    reason: ExceptionReason
    detail: str
    """Texto corto para quien revisa la bandeja. Nunca incluye el cuerpo recibido."""
    charge_id: str | None = None


@dataclass(frozen=True, slots=True)
class NoteApplication:
    """Lo que un pago aplica a una nota, calculado sobre la nota tal como se leyó."""

    debt_id: str
    cents: int
    paid_before: int
    """Pagado de la nota al leerla. La escritura falla si cambió desde entonces."""
    completes: bool
    """Con este pago la nota queda pagada completa."""
    from_reserved: bool = True
    """Sale de lo que un cobro pendiente tenía apartado. Un pago tardío o
    adicional no tenía nada apartado: sale de lo disponible de la nota."""


@dataclass(frozen=True, slots=True)
class Settlement:
    """Lo que la transacción que salda necesita además del pago."""

    charge: Charge
    """El cobro del pago tal como se leyó."""
    applications: tuple[NoteApplication, ...]
    """Una por nota que recibe dinero."""
    customer_name: str
    """Para el aviso en mostrador."""
    paid_at: int
    receipt: Receipt
    """El comprobante nace en la misma transacción, con su folio único."""
    balance_before: int
    """Saldo del cliente al leerlo. La escritura falla si cambió: el comprobante
    dice cuánto queda debiendo y no puede decir un saldo viejo."""
    settles_charge: bool = True
    """El cobro pasa de PENDING a PAID y suelta lo apartado. `False` en un pago
    tardío o adicional, que no cambia su cobro y sale de lo disponible."""
    moves_oldest: bool = False
    """El pago cierra la nota abierta más vieja del cliente: su fecha cambia."""
    oldest_open_after: int | None = None
    """Con `moves_oldest`: la fecha de la nota abierta más vieja que queda, si queda alguna."""

    @property
    def amount_cents(self) -> int:
        return self.receipt.amount_cents


DEBT_DISPUTED_EVENT = "DEBT_DISPUTED"
"""El cliente dijo «No reconozco esta nota». Se avisa en el mostrador; no es un pago."""
CHARGE_PAID_EVENT = "CHARGE_PAID"
LATE_PAYMENT_EVENT = "LATE_PAYMENT_APPLIED"
PAYMENT_HELD_EVENT = "PAYMENT_HELD"
"""Un pago se guardó en «Por revisar». No es un cobro saldado: la bocina no lo lee."""


def counter_event_type(settlement: Settlement) -> str:
    """El aviso de mostrador distingue el pago que no saldó su cobro."""
    return CHARGE_PAID_EVENT if settlement.settles_charge else LATE_PAYMENT_EVENT


class SettlementConflict(Exception):
    """El cobro, sus notas o el saldo cambiaron entre la lectura y la escritura,
    o el folio del comprobante ya existía.

    No se escribió nada. Quien decide debe volver a leer el cobro y decidir de nuevo.
    """


@dataclass(frozen=True, slots=True)
class StoredPayment:
    store_id: str
    """Siempre el negocio configurado en la instalación, nunca el de la metadata."""
    payment: PaymentNotification
    exception: ExceptionNote | None = None
    """Si viene, se abre una excepción junto con el pago, solo si el pago es nuevo."""
    settlement: Settlement | None = None
    """Si viene, el pago salda el cobro en la misma transacción, solo si es nuevo."""


@dataclass(frozen=True, slots=True)
class InboxResult:
    duplicate_delivery: bool = False
    recorded: tuple[str, ...] = ()
    """transactionId de los pagos nuevos."""
    duplicates: tuple[str, ...] = ()
    """transactionId de los pagos que ya existían. No cambian."""


class PaymentInbox(Protocol):
    def record(
        self,
        *,
        delivery: Delivery | None,
        payments: Sequence[StoredPayment],
        source: PaymentSource,
        received_at: int,
        store_id: str,
        delivery_exception: ExceptionNote | None = None,
    ) -> InboxResult:
        """Registra la entrega y sus pagos de forma atómica e idempotente.

        - `store_id` es el negocio de la instalación; bajo él se guardan las
          excepciones de la entrega (`delivery_exception`), que se escriben en
          la misma transacción y solo si la entrega es nueva.

        - Entrega ya vista (`webhook-id`): `duplicate_delivery`, sin ningún efecto.
        - Pago ya visto (`transactionId`): queda en `duplicates`; el original no cambia.
        - `delivery` es `None` en la conciliación, que no llega por webhook.
        - Un pago con `settlement` aplica a cada nota lo suyo, baja el saldo
          del cliente, guarda el comprobante con su folio y escribe el aviso de
          mostrador, todo o nada. Si salda su cobro, además lo pasa a PAID y
          baja lo apartado. Si algo cambió desde que se leyó, o el folio ya
          existía, lanza `SettlementConflict` sin escribir.
        """

    def apply_held(self, stored: StoredPayment, *, exception_id: str, by: str, at: int) -> None:
        """Aplica un pago que ya estaba guardado sin saldar, con su caso abierto.

        En una sola transacción salda como lo haría `record`, marca el pago
        como aplicado y cierra el caso. Lanza `SettlementConflict` sin escribir
        si algo cambió desde que se leyó, si el pago ya estaba aplicado o si el
        caso ya no está abierto.
        """


@dataclass(frozen=True, slots=True)
class QrCharge:
    id: str
    qr_string: str
    qr_image: str | None


@dataclass(frozen=True, slots=True)
class PushCharge:
    transaction_id: str
    codi_id: str


@dataclass(frozen=True, slots=True)
class PaymentLink:
    id: str
    url: str


@dataclass(frozen=True, slots=True)
class PaymentLinkStatus:
    id: str
    status: str
    client_reference_id: str | None
    transactions: tuple[Mapping[str, Any], ...]


@dataclass(frozen=True, slots=True)
class TransactionPage:
    items: tuple[Mapping[str, Any], ...]
    next_token: str | None


@dataclass(frozen=True, slots=True)
class ChargeMetadata:
    """Lo que pey devuelve en el webhook para localizar el cobro."""

    store_id: str
    charge_id: str
    extra: Mapping[str, str] = field(default_factory=dict)

    def as_dict(self) -> dict[str, str]:
        return {**self.extra, "storeId": self.store_id, "chargeId": self.charge_id}


class PaymentGatewayError(Exception):
    """pey rechazó la operación o no respondió."""


class VerificationUnavailable(PaymentGatewayError):
    """pey no dejó consultar los pagos de un cobro (por ejemplo, respondió 403).

    El cobro sigue como estaba: si se pagó, el aviso de pey lo salda igual.
    """

    def __init__(self, cause: Exception) -> None:
        super().__init__("pey no dejó consultar el pago")
        self.status = getattr(cause, "status", None)
        self.error_type = getattr(cause, "error_type", None)
        self.request_id = getattr(cause, "request_id", None)


class PeyGateway(Protocol):
    """La API de pey. Los montos entran en centavos; las consultas devuelven
    las transacciones tal como las entrega pey, para que el dominio las valide."""

    def create_qr(
        self,
        *,
        amount_cents: int,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
        generate_image: bool = False,
    ) -> QrCharge: ...

    def create_push(
        self,
        *,
        amount_cents: int,
        phone_number: str,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
    ) -> PushCharge: ...

    def create_payment_link(
        self,
        *,
        amount_cents: int,
        success_url: str,
        back_url: str,
        metadata: ChargeMetadata,
    ) -> PaymentLink: ...

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None) -> TransactionPage:
        """GET /transaction/codi/qr/{id}: 20 por página, las más recientes primero."""

    def get_transaction(self, transaction_id: str) -> Mapping[str, Any]:
        """GET /transaction/{id}."""

    def list_api_key_transactions(self, *, next_token: str | None = None) -> TransactionPage:
        """GET /transaction/api-key: hasta 80 por página, las más recientes primero."""

    def get_payment_link(self, payment_link_id: str) -> PaymentLinkStatus:
        """GET /payment-link/{id}."""


@dataclass(frozen=True, slots=True)
class PeyBankAccount:
    """Lo que pey dice de una cuenta registrada. Nunca trae la CLABE hacia la aplicación."""

    id: str
    status: CodiStatus
    error_message: str | None = None


class BankAccountGateway(Protocol):
    """Las cuentas bancarias en pey: registrar una y consultar su estado."""

    def create_bank_account(
        self, *, alias: str, name: str, clabe: str, entity: Entity
    ) -> PeyBankAccount: ...

    def get_bank_account(self, bank_account_id: str) -> PeyBankAccount: ...


class StoreAlreadyRegistered(Exception):
    """Ese usuario ya tiene una tienda: una cuenta, un negocio."""


class StoreDirectory(Protocol):
    """Qué negocios existen por alta propia y de quién es cada uno.

    Es lo único que cruza negocios: todo lo demás vive dentro de la partición
    de uno solo.
    """

    def store_of(self, user_id: str) -> str | None:
        """El negocio de ese usuario, o `None` si no ha dado de alta ninguno."""
        ...

    def get(self, store_id: str) -> Store | None: ...

    def add(self, store: Store) -> None:
        """Guarda el negocio y lo liga a su dueña. `StoreAlreadyRegistered` si ya tenía uno."""
        ...

    def save_bank_account(self, store_id: str, account: BankAccount) -> None: ...

    def list_ids(self) -> Sequence[str]: ...

    def awaiting_activation(self) -> Sequence[str]:
        """Negocios cuya cuenta todavía puede cambiar de estado."""
        ...


class IdempotencyKeyUsed(Exception):
    """La clave de idempotencia ya creó un cobro: se devuelve ese en lugar de otro."""

    def __init__(self, charge_id: str) -> None:
        super().__init__(charge_id)
        self.charge_id = charge_id


@dataclass(frozen=True, slots=True)
class OutsideClosure:
    """Una nota cerrada como «se pagó por fuera». No es un pago."""

    debt_id: str
    customer_id: str
    cents: int
    """Lo que faltaba de la nota al cerrarla."""
    closed_at: int
    by: str
    by_label: str | None = None


@dataclass(frozen=True, slots=True)
class CounterEvent:
    """Aviso para el mostrador. Caduca solo."""

    cursor: str
    type: str
    customer_name: str
    charge_id: str
    amount_cents: int
    created_at: int
    receipt_id: str | None = None
    origin: str | None = None
    """De dónde salió el cobro: mostrador, cliente o día de pago."""
    customer_id: str | None = None
    debt_id: str | None = None
    """La nota de la que habla un aviso de nota en duda."""
    partial: bool = False
    """El pago fue un abono: la bocina dice «abonó» en vez de «pagó»."""
    demo: bool = False
    """El pago es simulado, de la tienda de demostración."""


@dataclass(frozen=True, slots=True)
class ReceiptPage:
    receipts: Sequence[Receipt]
    next_cursor: str | None = None


@dataclass(frozen=True, slots=True)
class PaymentRecord:
    """Un pago guardado, como lo ve el corte del dueño."""

    transaction_id: str
    amount_cents: int
    channel: str
    paid_at: int
    settled: bool
    """Saldó un cobro. Si no, el pago está en la bandeja de excepciones."""
    customer_name: str | None = None
    charge_id: str | None = None
    exception_reason: str | None = None
    receipt_id: str | None = None
    folio: str | None = None
    origin: str | None = None
    late: bool = False
    demo: bool = False
    """Pago simulado de la tienda de demostración."""


class ExceptionStatus(StrEnum):
    OPEN = "OPEN"
    RESOLVED = "RESOLVED"


@dataclass(frozen=True, slots=True)
class ExceptionRecord:
    """Una excepción guardada, como la ve la bandeja del dueño."""

    id: str
    """Identificador opaco y apto para una URL. Lo arma el adaptador."""
    reason: str
    detail: str
    status: ExceptionStatus
    created_at: int
    amount_cents: int | None = None
    """Solo si la excepción viene de un pago."""
    transaction_id: str | None = None
    charge_id: str | None = None
    channel: str | None = None
    resolved_at: int | None = None
    resolved_by: str | None = None
    resolution_note: str | None = None

    @property
    def is_open(self) -> bool:
        return self.status is ExceptionStatus.OPEN


class Ledger(Protocol):
    """La libreta: clientes, deudas y cobros del negocio de la instalación.

    Cada método que cambia más de un registro lo hace en una sola transacción
    condicional. Si la condición no se cumple lanza `fiado.domain.errors.Conflict`.
    """

    def get_settings(self, defaults: StoreSettings) -> StoreSettings:
        """La configuración guardada sobre los valores de la instalación."""

    def put_settings(self, settings: StoreSettings) -> None: ...

    def add_customer(self, customer: Customer) -> None: ...

    def rotate_link(self, customer_id: str, *, at: int) -> Customer:
        """Sube la versión del enlace: los anteriores dejan de servir. Cuenta como compartir."""

    def set_link_enabled(self, customer_id: str, enabled: bool) -> Customer: ...

    def mark_link_shared(self, customer_id: str, *, at: int) -> None:
        """La tienda pidió el enlace para compartirlo: revive uno caducado por desuso."""

    def mark_link_seen(self, customer_id: str, *, day: str) -> None:
        """El enlace se abrió hoy. Escribe como mucho una vez al día."""

    def count_hit(self, subject: str, action: str, *, window_start: int, expires_at: int) -> int:
        """Suma una llamada al contador de esa ventana y devuelve cuántas van.

        El contador caduca solo cuando la ventana se cierra.
        """

    def set_payday(
        self,
        customer_id: str,
        *,
        payday: Payday | None,
        next_due_date: str | None,
        by: str,
        at: int,
        auto_push: bool,
        consent_by: str | None,
    ) -> Customer:
        """Fija o quita el día de pago y el cobro automático, y lo acomoda en su índice.

        `consent_by` registra un consentimiento nuevo; `None` conserva el que había.
        """
        ...

    def advance_payday(self, customer_id: str, *, from_date: str, to_date: str) -> None:
        """Mueve la fecha de pago solo si sigue siendo `from_date`. Si no, no hace nada."""
        ...

    def list_paydays(self, *, until: str, limit: int | None = None) -> Sequence[Customer]:
        """Clientes cuya fecha de pago es `until` o anterior, por fecha, desde su índice."""
        ...

    def get_pay_run(self, customer_id: str, due_date: str) -> PayRun | None: ...

    def claim_auto_attempt(
        self, customer_id: str, due_date: str, *, attempts_before: int, at: int
    ) -> None:
        """Cuenta un intento automático solo si llevaba `attempts_before`.

        `Conflict` si otra ejecución lo contó primero: así nunca salen dos solicitudes.
        """
        ...

    def release_auto_attempt(self, customer_id: str, due_date: str, *, at: int) -> None:
        """Devuelve el intento que no se gastó (pey respondió con límite de llamadas)."""
        ...

    def record_pay_run(
        self,
        customer_id: str,
        due_date: str,
        *,
        charge_id: str | None,
        result: RunResult | None,
        at: int,
    ) -> None:
        """Anota el último cobro y el resultado de la fecha, sin tocar los intentos."""
        ...

    def get_customer(self, customer_id: str) -> Customer | None: ...

    def list_customers(self) -> Sequence[Customer]: ...

    def add_debt(self, debt: Debt, *, enforce_credit_limit: bool = True) -> None:
        """Guarda la deuda y sube el saldo del cliente. `NotFound` si el cliente no existe.

        Si el cliente tiene límite de crédito y la nota dejaría su saldo arriba de él,
        lanza `CreditLimitExceeded`. La regla es condición de la misma escritura: dos
        notas simultáneas no pueden pasar juntas el límite.
        """

    def set_credit_limit(self, customer_id: str, limit_cents: int | None) -> Customer:
        """Fija o quita (`None`) el límite de crédito del cliente."""

    def get_debt(self, debt_id: str) -> Debt | None: ...

    def list_customer_debts(self, customer_id: str) -> Sequence[Debt]:
        """De la más reciente a la más antigua."""

    def list_open_debts(self, customer_id: str) -> Sequence[Debt]:
        """Las notas abiertas del cliente, de la más antigua a la más reciente."""

    def cancel_debt(self, debt: Debt, *, at: int, by: str | None = None) -> None:
        """OPEN -> CANCELLED y baja el saldo. Solo sin pagos y sin nada apartado.

        Si la nota estaba en duda, la misma transacción resuelve la duda y baja
        lo que el cliente tenía en duda.
        """

    def forgive_debt(
        self,
        debt: Debt,
        *,
        by: str,
        at: int,
        reason: ForgiveReason = ForgiveReason.FORGIVEN,
        by_label: str | None = None,
    ) -> None:
        """OPEN -> FORGIVEN: guarda lo perdonado y baja el saldo en una transacción.

        `debt` es la nota tal como se leyó; `Conflict` si cambió o tiene algo
        apartado. Con `SETTLED_OUTSIDE` es «Se pagó por fuera»: la misma
        transacción deja un renglón de cierre con su fecha, para sumar lo cerrado
        por fuera sin recorrer notas. Si estaba en duda, también resuelve la duda.
        """

    def dispute_debt(
        self, debt: Debt, *, reason: DisputeReason, at: int, customer_name: str
    ) -> None:
        """Marca la nota en duda: deja de estar disponible para cobros, el cliente
        sube lo que tiene en duda y sale el aviso de mostrador, todo o nada.

        `Conflict` si ya no está abierta, tiene algo apartado, ya está en duda
        o la tienda ya la resolvió.
        """

    def withdraw_dispute(self, debt: Debt) -> None:
        """El cliente quita su duda y la nota vuelve a los cobros. `Conflict` si ya no lo está."""

    def keep_disputed_debt(self, debt: Debt, *, by: str, at: int) -> None:
        """«Sí es suya»: guarda quién y cuándo, y la nota vuelve a los cobros."""

    def reserve_charge(self, charge: Charge, *, idempotency_key: str | None) -> None:
        """Apartar: guarda el cobro PENDING y aparta sus asignaciones, todo o nada.

        Cada nota sube lo apartado solo si le queda esa cantidad disponible, y
        el cliente sube lo apartado por el total. `Conflict` si alguna nota ya
        no tiene disponible. Lanza `IdempotencyKeyUsed` si la clave ya se usó.
        """

    def find_charge_by_idempotency_key(self, key: str) -> str | None: ...

    def attach_reference(self, charge: Charge) -> None:
        """Guarda la referencia de pey y la deja localizable por el índice 2."""

    def close_charge(self, charge: Charge, status: ChargeStatus) -> None:
        """Soltar: PENDING -> EXPIRED o CANCELLED y lo apartado vuelve a estar disponible."""

    def get_charge(self, charge_id: str) -> Charge | None: ...

    def find_charge_by_reference(self, reference: str) -> Charge | None:
        """Busca por el índice 2 y lee el cobro de forma consistente."""

    def list_events(self, *, after: str) -> Sequence[CounterEvent]: ...

    def list_debts_created_between(self, start: int, end: int) -> Sequence[Debt]:
        """Las notas anotadas en `[start, end)`, por rango de llave."""

    def get_receipt(self, receipt_id: str) -> Receipt | None: ...

    def find_receipt_by_folio(self, folio: str) -> Receipt | None:
        """`folio` ya normalizado. Dos lecturas por llave."""

    def list_customer_receipts(
        self, customer_id: str, *, limit: int, cursor: str | None = None
    ) -> ReceiptPage:
        """Del más reciente al más antiguo, por páginas."""

    def list_receipts_issued_between(self, start: int, end: int) -> Sequence[Receipt]:
        """Los comprobantes registrados en `[start, end)`, por rango de llave."""

    def list_outside_closures_between(self, start: int, end: int) -> Sequence["OutsideClosure"]:
        """Lo cerrado como «se pagó por fuera» en `[start, end)`, por rango de llave."""

    def list_exceptions_created_between(self, start: int, end: int) -> Sequence[ExceptionRecord]:
        """Las excepciones abiertas en `[start, end)`, por rango de llave."""

    def count_open_exceptions(self, *, before: int | None = None) -> int:
        """Casos por revisar, de cualquier día."""

    def list_pending_charges(
        self, *, valid_until_at_most: int | None = None, limit: int | None = None
    ) -> Sequence[Charge]:
        """Los cobros PENDING, del que vence primero al último, leídos del índice de pendientes.

        Con `valid_until_at_most` solo los que vencen hasta ese momento: es lo
        que lee el barrido de vigencias. Nunca recorre los cobros cerrados.
        """

    def list_exceptions(self) -> Sequence[ExceptionRecord]:
        """Toda la bandeja, de la más antigua a la más reciente."""

    def get_exception(self, exception_id: str) -> ExceptionRecord | None: ...

    def get_payment(self, transaction_id: str) -> PaymentNotification | None:
        """Un pago guardado, tal como llegó, para volver a decidir sobre él."""

    def resolve_exception(self, exception_id: str, *, note: str, by: str, at: int) -> None:
        """OPEN -> RESOLVED con la nota de quien la cierra. `Conflict` si ya no está abierta."""
