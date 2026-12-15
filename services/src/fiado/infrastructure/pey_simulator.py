"""Simulador de pey para desarrollo local. No mueve dinero ni toca la red.

Implementa el puerto `PeyGateway` con las mismas validaciones que el cliente
real y responde con identificadores ficticios. Guarda su estado en un archivo
JSON para que el servidor local, el emisor de webhooks y la conciliación vean
los mismos cobros aunque corran en procesos distintos.
"""

import json
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from fiado.application.ports import (
    ChargeMetadata,
    PaymentLink,
    PaymentLinkStatus,
    PeyBankAccount,
    PushCharge,
    QrCharge,
    TransactionPage,
)
from fiado.domain.clabe import is_valid_clabe
from fiado.domain.money import cents_to_pesos
from fiado.domain.stores import CodiStatus, Entity, codi_status
from fiado.infrastructure.pey_client import (
    RATE_LIMITED,
    PeyError,
    require_bank_safe_concept,
    require_expiration,
    require_https,
    require_phone_number,
    require_positive,
    require_qr_concept,
)

SIMULATED_API_KEY_ID = "01SIMULADORAPIKEY000000001"
QR_PAGE_SIZE = 20
API_KEY_PAGE_SIZE = 80

PUSH_REJECTED = "push-rejected"
"""La siguiente solicitud al celular falla, como cuando el banco no la acepta."""
CALL_LIMIT = "rate-limited"
"""La siguiente llamada falla con 429, ya agotados los reintentos del cliente."""
QUERY_FORBIDDEN = "query-forbidden"
"""La siguiente consulta de pagos responde 403, como una llave sin permiso de lectura."""
BANK_FORBIDDEN = "bank-forbidden"
"""La siguiente llamada de cuentas bancarias responde 403, como una llave sin ese permiso."""
BANK_NOT_FOUND = "bank-not-found"
"""La siguiente consulta de una cuenta responde 404, como una cuenta de otra llave."""
FAULTS = (PUSH_REJECTED, CALL_LIMIT, QUERY_FORBIDDEN, BANK_FORBIDDEN, BANK_NOT_FOUND)

_PAYABLE_TYPE = {"QR": "API_CODI_QR", "PUSH": "API_CODI_PN", "LINK": "PAYMENT_LINK"}
_EVENT_TYPE = {"QR": "codi.qr.payment_received", "PUSH": "codi.pn.payment_received"}


class UnknownSimulatedCharge(KeyError):
    """El simulador no tiene un cobro con esa referencia."""


def _new_id(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:20].upper()}"


class SimulatedPeyGateway:
    def __init__(self, *, state_path: Path, clock: Callable[[], int]) -> None:
        self._path = state_path
        self._clock = clock

    # --- Solo del simulador: fallas a pedido -------------------------------------

    def arm(self, fault: str, times: int = 1) -> None:
        """Hace fallar las siguientes `times` llamadas que toca la falla. Cero la quita."""
        if fault not in FAULTS:
            raise ValueError(f"Falla desconocida: {fault}")
        state = self._load()
        faults = state.setdefault("faults", {})
        if times > 0:
            faults[fault] = times
        else:
            faults.pop(fault, None)
        self._save(state)

    def _fail_if_armed(self, *faults: str) -> None:
        state = self._load()
        armed = state.get("faults", {})
        for fault in faults:
            if armed.get(fault, 0) <= 0:
                continue
            armed[fault] -= 1
            if not armed[fault]:
                del armed[fault]
            self._save(state)
            if fault == CALL_LIMIT:
                raise PeyError(
                    "Límite de llamadas alcanzado (simulado)",
                    status=RATE_LIMITED,
                    error_type="CALL_LIMIT_REACHED",
                )
            if fault in (QUERY_FORBIDDEN, BANK_FORBIDDEN):
                raise PeyError("Sin permiso (simulado)", status=403, error_type="FORBIDDEN")
            if fault == BANK_NOT_FOUND:
                raise PeyError(
                    "Bank Account not found (simulado)",
                    status=404,
                    error_type="BANK_ACCOUNT_NOT_FOUND",
                )
            raise PeyError(
                "La solicitud al celular fue rechazada (simulado)",
                status=422,
                error_type="PUSH_REJECTED",
            )

    # --- Cuentas bancarias --------------------------------------------------------

    def create_bank_account(
        self, *, alias: str, name: str, clabe: str, entity: Entity
    ) -> PeyBankAccount:
        """Como pey: valida la CLABE y deja la cuenta en trámite. La CLABE no se guarda."""
        self._fail_if_armed(CALL_LIMIT, BANK_FORBIDDEN)
        if not is_valid_clabe(clabe):
            raise PeyError("clabe is not valid (simulado)", status=400, error_type="INVALID_CLABE")
        state = self._load()
        account_id = _new_id("SIMBANK")
        state.setdefault("bankAccounts", {})[account_id] = {
            "alias": alias,
            "entity": entity.value,
            "codiStatus": CodiStatus.PENDING.value,
            "dateCreated": self._clock(),
        }
        self._save(state)
        return PeyBankAccount(id=account_id, status=CodiStatus.PENDING)

    def get_bank_account(self, bank_account_id: str) -> PeyBankAccount:
        self._fail_if_armed(CALL_LIMIT, BANK_FORBIDDEN, BANK_NOT_FOUND)
        found = self._load().get("bankAccounts", {}).get(bank_account_id)
        if found is None:
            raise PeyError(
                "Bank Account not found (simulado)",
                status=404,
                error_type="BANK_ACCOUNT_NOT_FOUND",
            )
        return PeyBankAccount(
            id=bank_account_id,
            status=codi_status(found["codiStatus"]),
            error_message=found.get("errorMessage"),
        )

    def set_bank_account_status(
        self, bank_account_id: str, status: CodiStatus, error_message: str | None = None
    ) -> None:
        """Solo del simulador: lo que haría Banxico días después."""
        state = self._load()
        account = state.get("bankAccounts", {}).get(bank_account_id)
        if account is None:
            raise KeyError(bank_account_id)
        account["codiStatus"] = status.value
        if error_message:
            account["errorMessage"] = error_message
        else:
            account.pop("errorMessage", None)
        self._save(state)

    def bank_account_ids(self) -> list[str]:
        return list(self._load().get("bankAccounts", {}))

    # --- Los tres canales de cobro ---------------------------------------------

    def create_qr(
        self,
        *,
        amount_cents: int,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
        generate_image: bool = False,
    ) -> QrCharge:
        require_expiration(expiration_seconds)
        require_positive(amount_cents)
        require_qr_concept(concept)
        self._fail_if_armed(CALL_LIMIT)
        qr_id = _new_id("SIMQR")
        self._add_charge(
            qr_id, "QR", amount_cents, concept, metadata, expiration_seconds, bank_account_id
        )
        # Texto inventado: sirve para dibujar un QR en pantalla, no para pagarlo.
        qr_string = json.dumps({"simulador": True, "id": qr_id, "monto": amount_cents})
        return QrCharge(id=qr_id, qr_string=qr_string, qr_image=None)

    def create_push(
        self,
        *,
        amount_cents: int,
        phone_number: str,
        concept: str,
        expiration_seconds: int,
        metadata: ChargeMetadata,
        bank_account_id: str | None = None,
    ) -> PushCharge:
        require_expiration(expiration_seconds)
        require_positive(amount_cents)
        require_phone_number(phone_number)
        require_bank_safe_concept(concept)
        self._fail_if_armed(CALL_LIMIT, PUSH_REJECTED)
        transaction_id = _new_id("SIMTX")
        self._add_charge(
            transaction_id,
            "PUSH",
            amount_cents,
            concept,
            metadata,
            expiration_seconds,
            bank_account_id,
        )
        return PushCharge(
            transaction_id=transaction_id, codi_id=f"{uuid.uuid4().int % 10**20:020d}"
        )

    def create_payment_link(
        self,
        *,
        amount_cents: int,
        success_url: str,
        back_url: str,
        metadata: ChargeMetadata,
    ) -> PaymentLink:
        require_positive(amount_cents)
        require_https(success_url, back_url)
        self._fail_if_armed(CALL_LIMIT)
        link_id = _new_id("SIMLINK")
        self._add_charge(link_id, "LINK", amount_cents, "", metadata, None)
        return PaymentLink(id=link_id, url=f"https://simulador.pey.invalid/l/{link_id}")

    # --- Consultas de conciliación ----------------------------------------------

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None) -> TransactionPage:
        self._fail_if_armed(CALL_LIMIT, QUERY_FORBIDDEN)
        charge = self._charge(qr_id, "QR")
        return _page(self._transactions_of(qr_id, charge), next_token, QR_PAGE_SIZE)

    def get_transaction(self, transaction_id: str) -> Mapping[str, Any]:
        self._fail_if_armed(CALL_LIMIT, QUERY_FORBIDDEN)
        charges = self._load()["charges"]
        for reference, charge in charges.items():
            for transaction in self._transactions_of(reference, charge):
                if transaction["id"] == transaction_id:
                    return transaction
        # Una solicitud al celular existe como transacción pendiente desde que se crea.
        charge = self._charge(transaction_id, "PUSH")
        return _transaction(transaction_id, "PENDING", transaction_id, charge, charge, None)

    def list_api_key_transactions(self, *, next_token: str | None = None) -> TransactionPage:
        charges = self._load()["charges"]
        transactions = [
            transaction
            for reference, charge in charges.items()
            for transaction in self._transactions_of(reference, charge)
        ]
        transactions.sort(key=lambda item: item["datePaid"], reverse=True)
        return _page(transactions, next_token, API_KEY_PAGE_SIZE)

    def get_payment_link(self, payment_link_id: str) -> PaymentLinkStatus:
        charge = self._charge(payment_link_id, "LINK")
        paid = sum(payment["amountCents"] for payment in charge["payments"])
        status = "PENDING" if not paid else "PAID" if paid >= charge["amountCents"] else "PARTIAL"
        return PaymentLinkStatus(
            id=payment_link_id,
            status=status,
            client_reference_id=charge["metadata"].get("chargeId"),
            transactions=tuple(_link_transaction(p, charge) for p in charge["payments"]),
        )

    # --- Solo del simulador: hacer que un cobro "se pague" ----------------------

    def pay(
        self,
        reference: str,
        *,
        amount_cents: int | None = None,
        transaction_id: str | None = None,
    ) -> dict[str, Any]:
        """Registra un pago del cobro y devuelve el evento de webhook que pey enviaría.

        Sin `amount_cents` paga el monto exacto. Llamarlo dos veces sobre el
        mismo QR produce dos transacciones, como pasa con un QR real.
        """
        state = self._load()
        charge = state["charges"].get(reference)
        if charge is None:
            raise UnknownSimulatedCharge(reference)
        kind = charge["kind"]
        if kind == "PUSH":
            transaction_id = reference  # la solicitud y su pago comparten identificador
        payment = {
            "transactionId": transaction_id or _new_id("SIMTX"),
            "amountCents": charge["amountCents"] if amount_cents is None else amount_cents,
            "datePaid": self._clock(),
        }
        charge["payments"] = [
            p for p in charge["payments"] if p["transactionId"] != payment["transactionId"]
        ] + [payment]
        self._save(state)
        return self.webhook_event(reference)

    def webhook_event(self, reference: str) -> dict[str, Any]:
        """El evento de webhook del último pago del cobro, con la forma que documenta pey."""
        charge = self._charge(reference)
        if not charge["payments"]:
            raise UnknownSimulatedCharge(f"{reference} no tiene pagos")
        kind = charge["kind"]
        if kind == "LINK":
            link = self.get_payment_link(reference)
            paid = sum(p["amountCents"] for p in charge["payments"])
            return {
                "type": "payment_link.status_updated",
                "apiKeyId": SIMULATED_API_KEY_ID,
                "paymentLinkId": reference,
                "status": link.status,
                "clientReferenceId": link.client_reference_id,
                "remainingAmount": float(cents_to_pesos(max(charge["amountCents"] - paid, 0))),
                "transactions": list(link.transactions),
            }
        payment = charge["payments"][-1]
        event: dict[str, Any] = {
            "type": _EVENT_TYPE[kind],
            "transactionId": payment["transactionId"],
            "apiKeyId": SIMULATED_API_KEY_ID,
            "amount": float(cents_to_pesos(payment["amountCents"])),
            "concept": charge["concept"],
            "datePaid": payment["datePaid"],
            "numRef": "0",
            "metadata": _metadata(charge),
        }
        if kind == "QR":
            event["codiQrId"] = reference
        return event

    # --- Estado -----------------------------------------------------------------

    def _add_charge(
        self,
        reference: str,
        kind: str,
        amount_cents: int,
        concept: str,
        metadata: ChargeMetadata,
        expiration_seconds: int | None,
        bank_account_id: str | None = None,
    ) -> None:
        state = self._load()
        state["charges"][reference] = {
            "kind": kind,
            # La cuenta destino que pidió la aplicación; sin ella, la de la llave.
            "bankAccountId": bank_account_id,
            "amountCents": amount_cents,
            "concept": concept,
            # pey devuelve todos los valores de la metadata como texto.
            "metadata": {key: str(value) for key, value in metadata.as_dict().items()},
            "createdAt": self._clock(),
            "expirationSeconds": expiration_seconds,
            "payments": [],
        }
        self._save(state)

    def _charge(self, reference: str, kind: str | None = None) -> dict[str, Any]:
        charge = self._load()["charges"].get(reference)
        if charge is None or (kind and charge["kind"] != kind):
            raise UnknownSimulatedCharge(reference)
        return charge

    def _transactions_of(self, reference: str, charge: dict[str, Any]) -> list[dict[str, Any]]:
        payments = sorted(charge["payments"], key=lambda p: p["datePaid"], reverse=True)
        return [
            _transaction(p["transactionId"], "PAID", reference, charge, p, p["datePaid"])
            for p in payments
        ]

    def _load(self) -> dict[str, Any]:
        if not self._path.exists():
            return {"charges": {}}
        return json.loads(self._path.read_text(encoding="utf-8"))

    def _save(self, state: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state, indent=2), encoding="utf-8")
        temporary.replace(self._path)


def _metadata(charge: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "description": charge["concept"],
        "trackingKey": "SIMULADOR",
        "externalMetadata": dict(charge["metadata"]),
    }


def _transaction(
    transaction_id: str,
    status: str,
    reference: str,
    charge: Mapping[str, Any],
    payment: Mapping[str, Any],
    date_paid: int | None,
) -> dict[str, Any]:
    transaction: dict[str, Any] = {
        "id": transaction_id,
        "status": status,
        "amount": float(cents_to_pesos(payment["amountCents"])),
        "currency": "MXN",
        "paymentMethod": "CODI",
        "payableType": _PAYABLE_TYPE[charge["kind"]],
        "payableId": reference,
        "dateCreated": charge["createdAt"],
        "metadata": _metadata(charge),
    }
    if date_paid is not None:
        transaction["datePaid"] = date_paid
    return transaction


def _link_transaction(payment: Mapping[str, Any], charge: Mapping[str, Any]) -> dict[str, Any]:
    amount = float(cents_to_pesos(payment["amountCents"]))
    return {
        "transactionId": payment["transactionId"],
        "paymentMethod": "CODI",
        "datePaid": payment["datePaid"],
        "amount": amount,
        "amountBreakdown": {"base": amount},
        "applicationFee": None,
        "metadata": _metadata(charge),
    }


def _page(items: list[dict[str, Any]], next_token: str | None, size: int) -> TransactionPage:
    start = int(next_token) if next_token else 0
    end = start + size
    return TransactionPage(
        items=tuple(items[start:end]),
        next_token=str(end) if end < len(items) else None,
    )
