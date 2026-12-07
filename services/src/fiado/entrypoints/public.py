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

from fiado.domain.errors import DomainError, NotFound, TooManyRequests, ValidationError
from fiado.entrypoints import bootstrap, presenters
from fiado.infrastructure.secrets import SecretNotConfigured

logger = Logger(service="fiado-public")
app = APIGatewayHttpResolver()

_BEARER = "bearer "
_STATUS_BY_ERROR = {ValidationError: 400, NotFound: 404, TooManyRequests: 429}


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    return app.resolve(event, context)


def _token() -> str | None:
    """El token del enlace. Sin él, la respuesta es la de cualquier enlace que no sirve."""
    headers = {name.lower(): value for name, value in (app.current_event.headers or {}).items()}
    value = headers.get("authorization") or ""
    return value[len(_BEARER) :].strip() if value.lower().startswith(_BEARER) else None


def _json(payload: dict[str, Any], status: int = 200, **headers: str) -> Response:
    return Response(
        status_code=status,
        content_type=content_types.APPLICATION_JSON,
        body=json.dumps(payload, ensure_ascii=False),
        # Ninguna respuesta pública se guarda: ni en el navegador ni en un intermediario.
        headers={"cache-control": "no-store", "referrer-policy": "no-referrer", **headers},
    )


@app.exception_handler(TooManyRequests)
def _rate_limited(error: TooManyRequests) -> Response:
    logger.warning("public_rate_limited", extra={"route": app.current_event.route_key})
    return _json(
        {"code": error.code, "message": str(error), "retryAfterSeconds": error.retry_after},
        429,
        **{"retry-after": str(error.retry_after)},
    )


@app.exception_handler(DomainError)
def _domain_error(error: DomainError) -> Response:
    status = next((s for kind, s in _STATUS_BY_ERROR.items() if isinstance(error, kind)), 400)
    # Solo el código: el motivo real de un enlace que no sirve no se distingue ni aquí.
    logger.info("public_rejected", extra={"code": error.code, "status": status})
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
    return _json(presenters.public_account(found))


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
