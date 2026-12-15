"""Cliente HTTP de la API de pey (https://api.pey.mx).

Implementa el puerto `PeyGateway`. El transporte se inyecta para que las
pruebas no toquen la red: pey no tiene ambiente de pruebas y toda llamada real
mueve dinero real.
"""

import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol

from fiado.application.ports import (
    ChargeMetadata,
    PaymentGatewayError,
    PaymentLink,
    PaymentLinkStatus,
    PeyBankAccount,
    PushCharge,
    QrCharge,
    TransactionPage,
)
from fiado.domain.charges import bank_safe_concept
from fiado.domain.money import cents_to_pesos
from fiado.domain.stores import Entity, codi_status

PEY_BASE_URL = "https://api.pey.mx"
MIN_EXPIRATION_SECONDS = 360
MAX_QR_CONCEPT_LENGTH = 40
DEFAULT_TIMEOUT_SECONDS = 10.0
# Ante 429 (CALL_LIMIT_REACHED): hasta 4 intentos con esperas de 1, 2 y 4 segundos.
MAX_ATTEMPTS = 4
INITIAL_BACKOFF_SECONDS = 1.0
RATE_LIMITED = 429

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class HttpResponse:
    status: int
    body: bytes


class HttpTransport(Protocol):
    def request(
        self, method: str, url: str, *, headers: Mapping[str, str], body: bytes | None
    ) -> HttpResponse: ...


class PeyError(PaymentGatewayError):
    """pey respondió con error o no se pudo contactar. Nunca incluye la llave."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        error_type: str | None = None,
        request_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.error_type = error_type
        self.request_id = request_id

    @property
    def retryable(self) -> bool:
        return self.status is None or self.status == 429 or self.status >= 500


class UrllibTransport:
    """Transporte real con la biblioteca estándar, sin dependencias extra."""

    def __init__(self, timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS) -> None:
        self._timeout = timeout_seconds

    def request(
        self, method: str, url: str, *, headers: Mapping[str, str], body: bytes | None
    ) -> HttpResponse:
        request = urllib.request.Request(url, data=body, headers=dict(headers), method=method)
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:  # noqa: S310
                return HttpResponse(response.status, response.read())
        except urllib.error.HTTPError as error:
            return HttpResponse(error.code, error.read())
        except (urllib.error.URLError, TimeoutError) as error:
            raise PeyError(f"No se pudo contactar a pey: {type(error).__name__}") from error


class PeyClient:
    def __init__(
        self,
        *,
        api_key: Callable[[], str],
        transport: HttpTransport | None = None,
        base_url: str = PEY_BASE_URL,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        # La llave se pide en cada llamada: el proveedor decide cómo cachearla.
        self._api_key = api_key
        self._transport = transport or UrllibTransport()
        self._base_url = base_url.rstrip("/")
        self._sleep = sleep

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
        # Un QR sin vigencia no expira y puede pagarse varias veces: siempre lleva una.
        require_expiration(expiration_seconds)
        require_positive(amount_cents)
        # Hay bancos que rechazan el cobro si el concepto lleva acentos o signos.
        concept = bank_safe_concept(concept)
        payload: dict[str, Any] = {
            "amount": _pesos(amount_cents),
            "concept": concept,
            "expiration": expiration_seconds,
            "generateImage": generate_image,
            "metadata": metadata.as_dict(),
        }
        if bank_account_id:
            payload["bankAccountId"] = bank_account_id
        data = self._post("/codi/qr", payload)
        return QrCharge(
            id=_required(data, "id"),
            qr_string=_required(data, "qrString"),
            qr_image=data.get("qrImage"),
        )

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
        concept = bank_safe_concept(concept)
        payload: dict[str, Any] = {
            "amount": _pesos(amount_cents),
            "phoneNumber": phone_number,
            "concept": concept,
            "expiration": expiration_seconds,
            "metadata": metadata.as_dict(),
        }
        if bank_account_id:
            payload["bankAccountId"] = bank_account_id
        data = self._post("/codi/pn", payload)
        return PushCharge(
            transaction_id=_required(data, "transactionId"),
            codi_id=_required(data, "codiId"),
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
        payload = {
            "amount": _pesos(amount_cents),
            "successUrl": success_url,
            "backUrl": back_url,
            "clientReferenceId": metadata.charge_id,
            "isMultiplePayments": False,
            "metadata": metadata.as_dict(),
        }
        data = self._post("/payment-link/create", payload)
        return PaymentLink(id=_required(data, "id"), url=_required(data, "url"))

    def list_qr_transactions(self, qr_id: str, *, next_token: str | None = None) -> TransactionPage:
        return self._page(f"/transaction/codi/qr/{_segment(qr_id)}", next_token)

    def get_transaction(self, transaction_id: str) -> Mapping[str, Any]:
        return self._request("GET", f"/transaction/{_segment(transaction_id)}")

    def list_api_key_transactions(self, *, next_token: str | None = None) -> TransactionPage:
        return self._page("/transaction/api-key", next_token)

    def get_payment_link(self, payment_link_id: str) -> PaymentLinkStatus:
        data = self._request("GET", f"/payment-link/{_segment(payment_link_id)}")
        transactions = data.get("transactions")
        reference = data.get("clientReferenceId")
        return PaymentLinkStatus(
            id=_required(data, "id"),
            status=_required(data, "status"),
            client_reference_id=reference if isinstance(reference, str) and reference else None,
            transactions=_objects(transactions),
        )

    def create_bank_account(
        self, *, alias: str, name: str, clabe: str, entity: Entity
    ) -> PeyBankAccount:
        """Registra la cuenta donde un negocio recibe sus cobros. La CLABE no se registra
        en ningún log: de la petición solo quedan el estado y el identificador de pey."""
        data = self._post(
            "/bank-account",
            {"alias": alias[:255], "name": name[:255], "clabe": clabe, "entity": entity.value},
        )
        return PeyBankAccount(id=_required(data, "id"), status=codi_status(data.get("codiStatus")))

    def get_bank_account(self, bank_account_id: str) -> PeyBankAccount:
        data = self._request("GET", f"/bank-account/{_segment(bank_account_id)}")
        message = data.get("errorMessage")
        return PeyBankAccount(
            id=_required(data, "id"),
            status=codi_status(data.get("codiStatus")),
            error_message=message if isinstance(message, str) and message else None,
        )

    def _page(self, path: str, next_token: str | None) -> TransactionPage:
        if next_token:
            path = f"{path}?{urllib.parse.urlencode({'nextToken': next_token})}"
        data = self._request("GET", path)
        token = data.get("nextToken")
        return TransactionPage(
            items=_objects(data.get("items")),
            next_token=token if isinstance(token, str) and token else None,
        )

    def _post(self, path: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        return self._request("POST", path, payload)

    def _request(
        self, method: str, path: str, payload: Mapping[str, Any] | None = None
    ) -> dict[str, Any]:
        headers = {"authorization": f"Bearer {self._api_key()}", "accept": "application/json"}
        body = None
        if payload is not None:
            headers["content-type"] = "application/json"
            body = json.dumps(payload).encode("utf-8")

        backoff = INITIAL_BACKOFF_SECONDS
        for attempt in range(1, MAX_ATTEMPTS + 1):
            response = self._transport.request(
                method, f"{self._base_url}{path}", headers=headers, body=body
            )
            data = _parse_json(response.body)
            if 200 <= response.status < 300:
                return data

            error = data.get("error") if isinstance(data.get("error"), dict) else {}
            # Solo identificadores: ni la llave ni el cuerpo de la petición.
            logger.warning(
                "pey_error status=%s type=%s requestId=%s attempt=%s",
                response.status,
                error.get("type"),
                error.get("requestId"),
                attempt,
            )
            if response.status == RATE_LIMITED and attempt < MAX_ATTEMPTS:
                self._sleep(backoff)
                backoff *= 2
                continue
            raise PeyError(
                str(error.get("message") or f"pey respondió {response.status}"),
                status=response.status,
                error_type=error.get("type"),
                request_id=error.get("requestId"),
            )
        raise AssertionError("inalcanzable")  # pragma: no cover


def _segment(value: str) -> str:
    """Identificador seguro para ir en la ruta de la URL."""
    if not value or not value.strip():
        raise ValueError("Falta el identificador")
    return urllib.parse.quote(value.strip(), safe="")


def _objects(value: object) -> tuple[Mapping[str, Any], ...]:
    if not isinstance(value, list):
        return ()
    return tuple(item for item in value if isinstance(item, dict))


def _pesos(amount_cents: int) -> float:
    # Dos decimales exactos; json los escribe como 150.5 y no como 150.50000001.
    return float(cents_to_pesos(amount_cents))


def require_positive(amount_cents: int) -> None:
    if isinstance(amount_cents, bool) or not isinstance(amount_cents, int) or amount_cents <= 0:
        raise ValueError("El monto debe ser un entero de centavos mayor a cero")


def require_qr_concept(concept: str) -> None:
    if len(concept) > MAX_QR_CONCEPT_LENGTH:
        raise ValueError(f"El concepto del QR admite hasta {MAX_QR_CONCEPT_LENGTH} caracteres")
    require_bank_safe_concept(concept)


def require_bank_safe_concept(concept: str) -> None:
    """El simulador se porta como el banco más estricto: sin acentos ni signos."""
    if concept != bank_safe_concept(concept):
        raise ValueError("El concepto debe ir sin acentos ni signos: algunos bancos lo rechazan")


def require_phone_number(phone_number: str) -> None:
    if not (phone_number.isascii() and phone_number.isdigit() and len(phone_number) == 10):
        raise ValueError("El celular debe tener exactamente 10 dígitos")


def require_https(*urls: str) -> None:
    for url in urls:
        if not url.startswith("https://"):
            raise ValueError("successUrl y backUrl deben ser HTTPS")


def require_expiration(expiration_seconds: int) -> None:
    if expiration_seconds < MIN_EXPIRATION_SECONDS:
        raise ValueError(f"La vigencia mínima es de {MIN_EXPIRATION_SECONDS} segundos")


def _parse_json(body: bytes) -> dict[str, Any]:
    try:
        data = json.loads(body) if body else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _required(data: Mapping[str, Any], key: str) -> str:
    value = data.get(key)
    if not isinstance(value, str) or not value:
        raise PeyError(f"La respuesta de pey no trae {key}")
    return value
