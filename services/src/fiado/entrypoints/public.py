"""Lambda pública: las rutas bajo /public, sin sesión.

Es una función aparte de la API del negocio, con permisos mínimos y su propia
concurrencia, para que un abuso aquí no afecte al personal de la tienda. Quien
llama se identifica con el token de su enlace en `Authorization: Bearer`,
nunca en la dirección. En los registros no aparecen tokens, celulares ni
nombres: solo identificadores internos.
"""

import json
from typing import Any

from aws_lambda_powertools import Logger
from aws_lambda_powertools.event_handler import APIGatewayHttpResolver, Response, content_types

from fiado.application.ports import PaymentGatewayError, VerificationUnavailable
from fiado.application.public_account import OwnCharge
from fiado.application.telemetry import PUBLIC_RESPONSE_4XX, PUBLIC_RESPONSE_429
from fiado.domain.charges import CustomerChargePending
from fiado.domain.errors import Conflict, DomainError, NotFound, TooManyRequests, ValidationError
from fiado.domain.links import split_store
from fiado.entrypoints import bootstrap, presenters, tenancy
from fiado.infrastructure.secrets import SecretNotConfigured

logger = Logger(service="fiado-public")
app = APIGatewayHttpResolver()

_BEARER = "bearer "
IDEMPOTENCY_HEADER = "idempotency-key"
_STATUS_BY_ERROR = {ValidationError: 400, NotFound: 404, Conflict: 409, TooManyRequests: 429}


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    # El enlace de una tienda dada de alta anuncia su negocio. Anunciarlo no da
    # acceso: la firma se comprueba después, con ese mismo negocio dentro.
    announced, _ = split_store(_bearer(event.get("headers") or {}))
    with tenancy.use_store(bootstrap.known_store_id(announced)):
        return app.resolve(event, context)


def _bearer(headers: Any) -> str | None:
    lowered = {str(name).lower(): value for name, value in dict(headers).items()}
    value = str(lowered.get("authorization") or "")
    return value[len(_BEARER) :].strip() if value.lower().startswith(_BEARER) else None


def _token() -> str | None:
    """El token del enlace. Sin él, la respuesta es la de cualquier enlace que no sirve."""
    token = _bearer(app.current_event.headers or {})
    announced, rest = split_store(token)
    if announced is None:
        return token
    # Solo se quita el prefijo si es el negocio que se está atendiendo; si no,
    # el enlace entero deja de tener forma válida y no abre nada.
    return str(rest) if announced == tenancy.current_store_id() else token


def _json(payload: dict[str, Any], status: int = 200, **headers: str) -> Response:
    return Response(
        status_code=status,
        content_type=content_types.APPLICATION_JSON,
        body=json.dumps(payload, ensure_ascii=False),
        # Ninguna respuesta pública se guarda: ni en el navegador ni en un intermediario.
        headers={"cache-control": "no-store", "referrer-policy": "no-referrer", **headers},
    )


def _charge_body(charge: dict[str, Any]) -> dict[str, Any]:
    """Un cobro con la hora del servidor: la cuenta regresiva no depende del reloj del teléfono."""
    return {"charge": charge, "serverTime": bootstrap.now()}


@app.exception_handler(TooManyRequests)
def _rate_limited(error: TooManyRequests) -> Response:
    logger.warning("public_rate_limited", extra={"route": app.current_event.route_key})
    bootstrap.telemetry().count(PUBLIC_RESPONSE_429)
    return _json(
        {"code": error.code, "message": str(error), "retryAfterSeconds": error.retry_after},
        429,
        **{"retry-after": str(error.retry_after)},
    )


@app.exception_handler(CustomerChargePending)
def _charge_pending(error: CustomerChargePending) -> Response:
    """Ya tiene un cobro suyo en curso: va con la respuesta para retomarlo o cancelarlo."""
    payload: dict[str, Any] = {"code": error.code, "message": str(error)}
    if error.charge is not None:
        payload["charge"] = presenters.own_charge(
            OwnCharge(error.charge, bootstrap.public_access().phone_last4(error.charge))
        )
    bootstrap.telemetry().count(PUBLIC_RESPONSE_4XX)
    return _json(payload, 409)


@app.exception_handler(VerificationUnavailable)
def _verification_unavailable(error: VerificationUnavailable) -> Response:
    """pey no dejó consultar el pago (por ejemplo, 403). El cobro sigue como estaba."""
    logger.error(
        "pey_verify_error",
        extra={"status": error.status, "type": error.error_type, "request_id": error.request_id},
    )
    return _json(
        {
            "code": "PAYMENT_NOT_CONFIRMED",
            "message": (
                "No pudimos confirmar tu pago con pey. Si ya pagaste, espera: el aviso llega solo."
            ),
        },
        502,
    )


@app.exception_handler(PaymentGatewayError)
def _gateway_error(error: PaymentGatewayError) -> Response:
    """pey no aceptó o no respondió. Lo apartado ya se soltó: se puede intentar de nuevo."""
    busy = getattr(error, "status", None) == 429
    logger.error(
        "pey_error",
        extra={"error_class": type(error).__name__, "status": getattr(error, "status", None)},
    )
    if busy:
        return _json(
            {
                "code": "PAYMENTS_BUSY",
                "message": "Hay muchos cobros ahora. Espera un minuto y vuelve a intentar.",
                "retryAfterSeconds": 60,
            },
            503,
            **{"retry-after": "60"},
        )
    return _json(
        {"code": "PAYMENTS_UNAVAILABLE", "message": "No pudimos crear tu cobro. Intenta de nuevo."},
        502,
    )


@app.exception_handler(DomainError)
def _domain_error(error: DomainError) -> Response:
    status = next((s for kind, s in _STATUS_BY_ERROR.items() if isinstance(error, kind)), 400)
    # Solo el código: el motivo real de un enlace que no sirve no se distingue ni aquí.
    logger.info("public_rejected", extra={"code": error.code, "status": status})
    bootstrap.telemetry().count(PUBLIC_RESPONSE_4XX)
    return _json({"code": error.code, "message": str(error)}, status)


@app.exception_handler(SecretNotConfigured)
def _not_ready(error: SecretNotConfigured) -> Response:
    logger.error("secret_not_configured", extra={"detail": str(error)})
    return _json({"code": "NOT_READY", "message": "El negocio todavía no activa Mi cuenta."}, 503)


@app.not_found
def _route_not_found(error: Exception) -> Response:
    return _json({"code": "NOT_FOUND", "message": "La ruta no existe."}, 404)


@app.get("/public/account")
def account() -> Response:
    """Todo lo que muestra Mi cuenta, en una sola llamada."""
    found = bootstrap.public_access().account(_token())
    logger.info("public_account_read", extra={"customer_id": found.customer.id})
    return _json(presenters.public_account(found, demo=bootstrap.demo_mode()))


def _body() -> dict[str, Any]:
    try:
        body = app.current_event.json_body
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise ValidationError("El cuerpo debe ser un objeto JSON.", "INVALID_BODY")
    return body


@app.post("/public/charges")
def create_charge() -> Response:
    """El cliente paga desde su celular: `all` o `amountCents`, por PUSH o QR."""
    body = _body()
    headers = {name.lower(): value for name, value in (app.current_event.headers or {}).items()}
    found = bootstrap.public_access().pay(
        _token(),
        channel=body.get("channel"),
        amount_cents=body.get("amountCents"),
        everything=body.get("all", False),
        idempotency_key=headers.get(IDEMPOTENCY_HEADER) or None,
    )
    logger.info(
        "public_charge_created",
        extra={
            "charge_id": found.charge.id,
            "channel": found.charge.channel.value,
            "kind": found.charge.kind.value,
        },
    )
    return _json(_charge_body(presenters.own_charge(found)), 201)


@app.get("/public/charges/<charge_id>")
def get_charge(charge_id: str) -> Response:
    found = bootstrap.public_access().charge(_token(), charge_id)
    return _json(_charge_body(presenters.own_charge(found)))


@app.post("/public/charges/<charge_id>/verify")
def verify_charge(charge_id: str) -> Response:
    found = bootstrap.public_access().verify_charge(_token(), charge_id)
    logger.info(
        "public_charge_verified",
        extra={"charge_id": found.charge.id, "status": found.charge.status.value},
    )
    return _json(_charge_body(presenters.own_charge(found)))


@app.post("/public/charges/<charge_id>/cancel")
def cancel_charge(charge_id: str) -> Response:
    found = bootstrap.public_access().cancel_charge(_token(), charge_id)
    logger.info("public_charge_cancelled", extra={"charge_id": found.charge.id})
    return _json(_charge_body(presenters.own_charge(found)))


@app.post("/public/debts/<debt_id>/dispute")
def dispute_debt(debt_id: str) -> Response:
    """«No reconozco esta nota»: el cliente la pone en duda con un motivo de la lista."""
    debt = bootstrap.public_access().dispute(_token(), debt_id, reason=_body().get("reason"))
    logger.info(
        "public_debt_disputed",
        extra={
            "debt_id": debt.id,
            "reason": debt.dispute_reason.value if debt.dispute_reason else None,
        },
    )
    return _json({"debt": presenters.public_debt(debt)}, 201)


@app.delete("/public/debts/<debt_id>/dispute")
def withdraw_dispute(debt_id: str) -> Response:
    """El cliente quita su duda mientras la tienda no la haya resuelto."""
    debt = bootstrap.public_access().withdraw_dispute(_token(), debt_id)
    logger.info("public_dispute_withdrawn", extra={"debt_id": debt.id})
    return _json({"debt": presenters.public_debt(debt)})


@app.put("/public/payday")
def set_payday() -> Response:
    """El cliente fija, cambia o quita su día de pago y su cobro automático."""
    body = _body()
    updated = bootstrap.public_access().set_payday(
        _token(),
        frequency=body.get("frequency"),
        day=body.get("day"),
        auto_push=body.get("autoPush"),
    )
    logger.info(
        "public_payday_set",
        extra={
            "customer_id": updated.id,
            "frequency": updated.payday.frequency.value if updated.payday else None,
            "auto_push": updated.auto_push,
        },
    )
    return _json({"payday": presenters.payday(updated)})


@app.get("/public/receipts/<receipt_id>")
def own_receipt(receipt_id: str) -> Response:
    found = bootstrap.public_access().receipt(_token(), receipt_id)
    logger.info("public_receipt_read", extra={"receipt_id": found.receipt.id})
    return _json({"receipt": presenters.own_receipt(found)})


@app.get("/public/receipt")
def verify_receipt() -> Response:
    """Comprueba un comprobante con el token de su enlace. Devuelve lo mínimo."""
    found = bootstrap.public_access().verify_receipt(_token())
    logger.info("public_receipt_verified", extra={"receipt_id": found.receipt.id})
    return _json({"receipt": presenters.verified_receipt(found)})


# --- Tienda de demostración ---------------------------------------------------------

if bootstrap.demo_mode():
    from fiado.demo import routes as demo_routes

    demo_routes.register_public(app, logger=logger, json=_json, token=_token)
