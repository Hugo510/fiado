"""Alta de tiendas: una dueña registra su negocio con la cuenta donde cobra.

La CLABE y el titular se validan, viajan a pey y se olvidan: del registro solo
queda el identificador que devuelve pey, los últimos cuatro dígitos, el estado
y las fechas. Mientras la cuenta no esté activa en CoDi la tienda puede fiar,
pero no cobrar.
"""

from collections.abc import Callable
from dataclasses import dataclass

from fiado.application.ports import (
    BankAccountGateway,
    PaymentGatewayError,
    StoreAlreadyRegistered,
    StoreDirectory,
)
from fiado.domain.clabe import last_four
from fiado.domain.errors import Conflict, DomainError, ValidationError
from fiado.domain.stores import (
    ACTIVATION_NOTICE,
    BankAccount,
    CodiStatus,
    Store,
    new_application,
)


class BankAccountRejected(DomainError):
    """pey no registró la cuenta. El mensaje dice qué hacer; nunca trae la CLABE."""

    code = "BANK_ACCOUNT_REJECTED"

    def __init__(self, message: str, code: str, *, retryable: bool = False) -> None:
        super().__init__(message, code)
        self.retryable = retryable


def explain(error: PaymentGatewayError) -> BankAccountRejected:
    """El error de pey al registrar o consultar una cuenta, dicho para la dueña."""
    status = getattr(error, "status", None)
    kind = getattr(error, "error_type", None)
    if kind == "INVALID_CLABE":
        return BankAccountRejected(
            "pey no aceptó esa CLABE. Revisa los dígitos y que tu banco tenga CoDi.",
            "INVALID_CLABE",
        )
    if status == 400:
        return BankAccountRejected(
            "pey no aceptó los datos de la cuenta. Revisa el titular y la CLABE.",
            "BANK_ACCOUNT_INVALID",
        )
    if status in (401, 403):
        return BankAccountRejected(
            "Fiado no tiene permiso en pey para registrar cuentas. No es un problema de tu "
            "CLABE: avisa a quien administra Fiado.",
            "BANK_ACCOUNT_FORBIDDEN",
        )
    if status == 404:
        return BankAccountRejected(
            "pey no encontró esa cuenta. Vuelve a registrarla o avisa a quien administra Fiado.",
            "BANK_ACCOUNT_NOT_FOUND",
        )
    return BankAccountRejected(
        "pey no respondió. No se registró nada: inténtalo de nuevo en unos minutos.",
        "BANK_ACCOUNT_UNAVAILABLE",
        retryable=True,
    )


class Stores:
    def __init__(
        self,
        *,
        directory: StoreDirectory,
        pey: Callable[[], BankAccountGateway],
        clock: Callable[[], int],
        new_store_id: Callable[[], str],
    ) -> None:
        self._directory = directory
        self._pey = pey
        self._clock = clock
        self._new_store_id = new_store_id

    def store_of(self, user_id: str) -> Store | None:
        store_id = self._directory.store_of(user_id)
        return self._directory.get(store_id) if store_id else None

    def get(self, store_id: str) -> Store | None:
        return self._directory.get(store_id)

    def register(
        self, user_id: str, *, store_name: object, holder: object, clabe: object, entity: object
    ) -> Store:
        if not user_id:
            raise ValidationError("Entra con tu cuenta para registrar tu tienda.", "NO_USER")
        application = new_application(
            store_name=store_name, holder=holder, clabe=clabe, entity=entity
        )
        if self._directory.store_of(user_id) is not None:
            raise Conflict("Tu cuenta ya tiene una tienda registrada.", "STORE_ALREADY_REGISTERED")
        try:
            registered = self._pey().create_bank_account(
                alias=application.store_name,
                name=application.holder,
                clabe=application.clabe,
                entity=application.entity,
            )
        except PaymentGatewayError as error:
            raise explain(error) from error
        now = self._clock()
        account = BankAccount(
            pey_id=registered.id,
            clabe_last4=last_four(application.clabe),
            status=CodiStatus.PENDING,
            registered_at=now,
            checked_at=now,
        ).checked(registered.status, at=now, error_message=registered.error_message)
        store = Store(
            id=self._new_store_id(),
            name=application.store_name,
            owner_id=user_id,
            created_at=now,
            bank_account=account,
        )
        try:
            self._directory.add(store)
        except StoreAlreadyRegistered:
            raise Conflict(
                "Tu cuenta ya tiene una tienda registrada.", "STORE_ALREADY_REGISTERED"
            ) from None
        return store

    def require_collecting(self, store_id: str) -> BankAccount:
        """La cuenta activa del negocio, o por qué todavía no puede cobrar."""
        store = self._directory.get(store_id)
        if store is None:
            raise Conflict("Este negocio no tiene una cuenta para cobrar.", "BANK_ACCOUNT_MISSING")
        account = store.bank_account
        if account.status is CodiStatus.ERROR:
            raise Conflict(
                "Tu cuenta para cobrar tuvo un problema al activarse. Puedes seguir anotando "
                "fiado; para cobrar, avisa a quien administra Fiado.",
                "BANK_ACCOUNT_ERROR",
            )
        if not account.can_collect:
            raise Conflict(
                f"Tu cuenta para cobrar todavía no está activa. {ACTIVATION_NOTICE} "
                "Mientras tanto puedes seguir anotando fiado.",
                "BANK_ACCOUNT_NOT_ACTIVE",
            )
        return account


@dataclass(frozen=True, slots=True)
class RefreshReport:
    checked: int = 0
    activated: int = 0
    failed: int = 0
    unreachable: int = 0


class RefreshBankAccounts:
    """Pregunta a pey por las cuentas que siguen en trámite. Lo corre el programador."""

    def __init__(
        self,
        *,
        directory: StoreDirectory,
        pey: Callable[[], BankAccountGateway],
        clock: Callable[[], int],
    ) -> None:
        self._directory = directory
        self._pey = pey
        self._clock = clock

    def execute(self) -> RefreshReport:
        checked = activated = failed = unreachable = 0
        for store_id in self._directory.awaiting_activation():
            store = self._directory.get(store_id)
            if store is None or store.bank_account.settled:
                continue
            try:
                found = self._pey().get_bank_account(store.bank_account.pey_id)
            except PaymentGatewayError as error:
                # Un 404 es definitivo (no existe o es de otra llave); lo demás se reintenta.
                if getattr(error, "status", None) != 404:
                    unreachable += 1
                    continue
                found_status, message = CodiStatus.ERROR, "pey ya no reconoce esta cuenta."
            else:
                found_status, message = found.status, found.error_message
            updated = store.bank_account.checked(
                found_status, at=self._clock(), error_message=message
            )
            self._directory.save_bank_account(store.id, updated)
            checked += 1
            activated += updated.status is CodiStatus.ACTIVE
            failed += updated.status is CodiStatus.ERROR
        return RefreshReport(checked, activated, failed, unreachable)
