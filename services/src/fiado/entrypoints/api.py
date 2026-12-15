"""Lambda de API: todas las rutas bajo /api. API Gateway ya validó el token.

Aquí solo se traduce HTTP a casos de uso: se lee quién llama y con qué rol, se
invoca el caso de uso y se da forma a la respuesta. Los errores salen con un
código estable y un mensaje legible, sin detalles internos.
"""

import json
from contextvars import ContextVar
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from aws_lambda_powertools import Logger
from aws_lambda_powertools.event_handler import APIGatewayHttpResolver, Response, content_types

from fiado.application.ports import PaymentGatewayError, VerificationUnavailable
from fiado.application.stores import BankAccountRejected
from fiado.domain.errors import (
    Conflict,
    DomainError,
    Forbidden,
    NotFound,
    TooManyRequests,
    ValidationError,
)
from fiado.domain.receipts import Receipt
from fiado.domain.roles import Actor, Role
from fiado.entrypoints import bootstrap, presenters, tenancy
from fiado.infrastructure.secrets import SecretNotConfigured

logger = Logger(service="fiado-api")
app = APIGatewayHttpResolver()

IDEMPOTENCY_HEADER = "idempotency-key"
_STATUS_BY_ERROR = {
    ValidationError: 400,
    Forbidden: 403,
    NotFound: 404,
    Conflict: 409,
    TooManyRequests: 429,
}


NO_STORE = "sin-tienda"
"""Partición vacía para quien entra sin negocio: nunca la del negocio de la instalación."""

_registered_owner: ContextVar[bool] = ContextVar("fiado_registered_owner", default=False)


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    store_id, registered = _store_of_caller(event)
    token = _registered_owner.set(registered)
    try:
        with tenancy.use_store(store_id):
            return app.resolve(event, context)
    finally:
        _registered_owner.reset(token)


def _claims(event: dict[str, Any]) -> dict[str, Any]:
    context = event.get("requestContext") or {}
    return ((context.get("authorizer") or {}).get("jwt") or {}).get("claims") or {}


def _groups(claims: dict[str, Any]) -> set[str]:
    # API Gateway entrega los grupos de Cognito como texto: "[owner]" o "[a b]".
    return set(str(claims.get("cognito:groups", "")).strip("[]").replace(",", " ").split())


def _store_of_caller(event: dict[str, Any]) -> tuple[str | None, bool]:
    """El negocio de quien llama, decidido solo con su token.

    Quien tiene un rol en el grupo de usuarios (dueña o empleado) es del negocio
    de la instalación, como siempre. Con el alta de tiendas encendida, cualquier
    otra cuenta es de la tienda que dio de alta, o de ninguna todavía.
    """
    if not tenancy.self_service_enabled():
        return None, False
    claims = _claims(event)
    if _groups(claims) & {Role.OWNER.value, Role.EMPLOYEE.value}:
        return None, False
    user_id = str(claims.get("sub") or "")
    store_id = bootstrap.stores().store_of_user(user_id) if user_id else None
    return (store_id, True) if store_id else (NO_STORE, False)


# --- Quién llama -------------------------------------------------------------------


def current_actor() -> Actor:
    """El usuario y su rol salen de los claims que entrega el autorizador."""
    claims = _claims(app.current_event.raw_event)
    groups = _groups(claims)
    user_id = str(claims.get("sub") or "")
    if user_id and _registered_owner.get():
        # Quien dio de alta la tienda es su dueña: lo dice el directorio, no el token.
        groups = {Role.OWNER.value}
    elif user_id and tenancy.self_service_enabled() and not groups:
        raise Forbidden("Tu cuenta todavía no tiene una tienda registrada.", "NO_STORE")
    if not user_id or not groups & {Role.OWNER.value, Role.EMPLOYEE.value}:
        raise Forbidden("Tu usuario no tiene un rol en este negocio.", "NO_ROLE")
    role = Role.OWNER if Role.OWNER.value in groups else Role.EMPLOYEE
    name = claims.get("name")
    return Actor(
        user_id=user_id,
        role=role,
        email=claims.get("email"),
        name=name if isinstance(name, str) else None,
    )


def _body() -> dict[str, Any]:
    try:
        body = app.current_event.json_body
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise ValidationError("El cuerpo debe ser un objeto JSON.", "INVALID_BODY")
    return body


def _json(payload: dict[str, Any], status: int = 200) -> Response:
    return Response(
        status_code=status,
        content_type=content_types.APPLICATION_JSON,
        body=json.dumps(payload, ensure_ascii=False),
        headers={"cache-control": "no-store"},
    )


def _error(status: int, code: str, message: str) -> Response:
    return _json({"code": code, "message": message}, status)


# --- Errores -----------------------------------------------------------------------


def _charge_body(charge: dict[str, Any]) -> dict[str, Any]:
    """Un cobro con la hora del servidor: la cuenta regresiva no depende del reloj del teléfono."""
    return {"charge": charge, "serverTime": bootstrap.now()}


@app.exception_handler(DomainError)
def _domain_error(error: DomainError) -> Response:
    status = next((s for kind, s in _STATUS_BY_ERROR.items() if isinstance(error, kind)), 400)
    return _error(status, error.code, str(error))


@app.exception_handler(BankAccountRejected)
def _bank_account_rejected(error: BankAccountRejected) -> Response:
    """pey no registró la cuenta. 400 si es de los datos; 502 si es de pey o de la llave."""
    invalid = error.code in ("INVALID_CLABE", "BANK_ACCOUNT_INVALID")
    cause = error.__cause__
    logger.warning(
        "bank_account_rejected",
        extra={
            "code": error.code,
            "status": getattr(cause, "status", None),
            "type": getattr(cause, "error_type", None),
            "request_id": getattr(cause, "request_id", None),
        },
    )
    return _error(400 if invalid else 502, error.code, str(error))


@app.exception_handler(PaymentGatewayError)
def _gateway_error(error: PaymentGatewayError) -> Response:
    logger.error("pey_error", extra={"error_class": type(error).__name__, "detail": str(error)})
    return _error(502, "PAYMENTS_UNAVAILABLE", "No pudimos crear el cobro. Intenta de nuevo.")


@app.exception_handler(VerificationUnavailable)
def _verification_unavailable(error: VerificationUnavailable) -> Response:
    """pey no dejó consultar el pago (por ejemplo, 403). El cobro sigue como estaba."""
    logger.error(
        "pey_verify_error",
        extra={"status": error.status, "type": error.error_type, "request_id": error.request_id},
    )
    return _error(
        502,
        "PAYMENT_NOT_CONFIRMED",
        "No pudimos confirmar el pago con pey. Si ya pagó, espera el aviso: llega solo.",
    )


@app.exception_handler(SecretNotConfigured)
def _not_ready(error: SecretNotConfigured) -> Response:
    logger.error("secret_not_configured", extra={"detail": str(error)})
    return _error(503, "NOT_READY", "El negocio todavía no termina de configurar sus cobros.")


@app.not_found
def _route_not_found(error: Exception) -> Response:
    return _error(404, "NOT_FOUND", "La ruta no existe.")


# --- Rutas -------------------------------------------------------------------------


@app.get("/api/me")
def me() -> Response:
    actor = current_actor()
    settings = bootstrap.settings().current()
    return _json(
        {
            "user": {"id": actor.user_id, "email": actor.email, "role": actor.role.value},
            "store": {
                "id": tenancy.current_store_id(),
                "name": bootstrap.store_name(),
                "minPartialCents": settings.min_partial_cents,
                "paymentLinkEnabled": bootstrap.payment_link_enabled(),
                # Solo las tiendas dadas de alta traen su cuenta; la de la instalación, `null`.
                "bankAccount": presenters.bank_account(bootstrap.registered_store()),
                "creditLimitsEnabled": settings.credit_limits_enabled,
                # La web no adivina si es la tienda de demostración: lo dice el servidor.
                "demo": bootstrap.demo_mode(),
            },
        }
    )


@app.post("/api/stores")
def register_store() -> Response:
    """Alta de una tienda con su cuenta para cobrar. La CLABE va a pey y no se guarda."""
    if not tenancy.self_service_enabled():
        raise NotFound("La ruta no existe.", "NOT_FOUND")
    claims = _claims(app.current_event.raw_event)
    if _groups(claims) & {Role.OWNER.value, Role.EMPLOYEE.value}:
        raise Conflict("Tu cuenta ya pertenece a un negocio.", "STORE_ALREADY_REGISTERED")
    body = _body()
    store = bootstrap.stores().register(
        str(claims.get("sub") or ""),
        store_name=body.get("storeName"),
        holder=body.get("holder"),
        clabe=body.get("clabe"),
        entity=body.get("entity"),
    )
    # Ni la CLABE ni el titular llegan al registro: solo el negocio y el estado.
    logger.info(
        "store_registered",
        extra={"store_id": store.id, "codi_status": store.bank_account.status.value},
    )
    return _json(
        {
            "store": {
                "id": store.id,
                "name": store.name,
                "bankAccount": presenters.bank_account(store),
            }
        },
        201,
    )


@app.get("/api/customers")
def list_customers() -> Response:
    actor = current_actor()
    customers = bootstrap.customers().list()
    return _json({"customers": [presenters.customer(c, actor) for c in customers]})


@app.post("/api/customers")
def register_customer() -> Response:
    actor = current_actor()
    body = _body()
    customer = bootstrap.customers().register(
        name=body.get("name"), phone=body.get("phone"), consent=body.get("consent")
    )
    logger.info("customer_registered", extra={"customer_id": customer.id, "by": actor.user_id})
    return _json({"customer": presenters.customer(customer, actor)}, 201)


@app.put("/api/customers/<customer_id>/credit-limit")
def set_credit_limit(customer_id: str) -> Response:
    actor = current_actor()
    customer = bootstrap.customers().set_credit_limit(
        actor, customer_id, _body().get("creditLimitCents")
    )
    logger.info(
        "credit_limit_changed",
        extra={
            "customer_id": customer.id,
            "by": actor.user_id,
            "has_limit": customer.credit_limit_cents is not None,
        },
    )
    return _json({"customer": presenters.customer(customer, actor)})


@app.get("/api/customers/<customer_id>/debts")
def customer_debts(customer_id: str) -> Response:
    actor = current_actor()
    # Barrido de vigencias: un cobro vencido suelta sus deudas antes de mostrarlas.
    expired = bootstrap.charges().sweep_expired()
    if expired:
        logger.info("charges_expired", extra={"count": expired})
    account = bootstrap.customers().debts_of(actor, customer_id)
    pending = bootstrap.charges().pending_of(customer_id)
    held = bootstrap.exceptions().held_charge_ids([each.id for each in pending])
    account = replace(account, pending_charges=pending, held_charge_ids=held)
    return _json(presenters.customer_debts(account, actor))


@app.post("/api/debts")
def record_debt() -> Response:
    actor = current_actor()
    body = _body()
    debt = bootstrap.customers().record_debt(
        actor,
        customer_id=body.get("customerId"),
        concept=body.get("concept"),
        amount_cents=body.get("amountCents"),
    )
    logger.info("debt_recorded", extra={"debt_id": debt.id, "by": actor.user_id})
    return _json({"debt": presenters.debt(debt)}, 201)


@app.post("/api/debts/<debt_id>/cancel")
def cancel_debt(debt_id: str) -> Response:
    actor = current_actor()
    debt = bootstrap.customers().cancel_debt(actor, debt_id)
    logger.info("debt_cancelled", extra={"debt_id": debt.id, "by": actor.user_id})
    return _json({"debt": presenters.debt(debt)})


@app.post("/api/debts/<debt_id>/forgive")
def forgive_debt(debt_id: str) -> Response:
    """Perdona el resto de una nota con pago parcial. Solo del dueño."""
    actor = current_actor()
    debt = bootstrap.customers().forgive_debt(actor, debt_id)
    logger.info(
        "debt_forgiven",
        extra={"debt_id": debt.id, "forgiven_cents": debt.forgiven_cents, "by": actor.user_id},
    )
    return _json({"debt": presenters.debt(debt)})


@app.post("/api/debts/<debt_id>/settle-outside")
def settle_debt_outside(debt_id: str) -> Response:
    """«Se pagó por fuera»: cierra lo que falta sin que sea un pago. Dueño o empleado."""
    actor = current_actor()
    debt = bootstrap.customers().settle_outside(actor, debt_id)
    logger.info(
        "debt_settled_outside",
        extra={"debt_id": debt.id, "cents": debt.forgiven_cents, "by": actor.user_id},
    )
    return _json({"debt": presenters.debt(debt)})


@app.get("/api/disputes")
def list_disputes() -> Response:
    """Las notas que algún cliente no reconoce. Dueño y empleado."""
    actor = current_actor()
    return _json(presenters.dispute_list(bootstrap.disputes().list(), actor))


@app.post("/api/debts/<debt_id>/dispute/resolve")
def resolve_dispute(debt_id: str) -> Response:
    """Resuelve una nota en duda: se mantiene, se cancela, se perdona lo que
    falta o se pagó por fuera. Cancelar y perdonar son solo del dueño."""
    actor = current_actor()
    debt = bootstrap.disputes().resolve(actor, debt_id, _body().get("resolution"))
    logger.info(
        "dispute_resolved",
        extra={
            "debt_id": debt.id,
            "resolution": debt.dispute_resolution.value if debt.dispute_resolution else None,
            "by": actor.user_id,
        },
    )
    return _json({"debt": presenters.debt(debt)})


@app.post("/api/charges")
def create_charge() -> Response:
    actor = current_actor()
    body = _body()
    headers = {name.lower(): value for name, value in (app.current_event.headers or {}).items()}
    charge = bootstrap.charges().create(
        actor,
        debt_ids=body.get("debtIds"),
        customer_id=body.get("customerId"),
        amount_cents=body.get("amountCents"),
        channel=body.get("channel"),
        idempotency_key=headers.get(IDEMPOTENCY_HEADER) or None,
    )
    logger.info(
        "charge_created",
        extra={
            "charge_id": charge.id,
            "channel": charge.channel.value,
            "kind": charge.kind.value,
            "origin": charge.origin.value,
            "by": actor.user_id,
        },
    )
    return _json(_charge_body(presenters.charge(charge)), 201)


@app.get("/api/charges/<charge_id>")
def get_charge(charge_id: str) -> Response:
    current_actor()
    return _json(_charge_body(presenters.charge(bootstrap.charges().get(charge_id))))


@app.post("/api/charges/<charge_id>/verify")
def verify_charge(charge_id: str) -> Response:
    current_actor()
    return _json(_charge_body(presenters.charge(bootstrap.charges().verify(charge_id))))


@app.post("/api/charges/<charge_id>/cancel")
def cancel_charge(charge_id: str) -> Response:
    actor = current_actor()
    charge = bootstrap.charges().cancel(charge_id)
    logger.info("charge_cancelled", extra={"charge_id": charge.id, "by": actor.user_id})
    return _json(_charge_body(presenters.charge(charge)))


@app.get("/api/customers/<customer_id>/receipts")
def customer_receipts(customer_id: str) -> Response:
    """Comprobantes del cliente, del más reciente al más antiguo, por páginas."""
    current_actor()
    cursor = (app.current_event.query_string_parameters or {}).get("cursor") or None
    page = bootstrap.receipts().of_customer(customer_id, cursor=cursor)
    return _json(presenters.receipt_page(page, bootstrap.store_name()))


@app.get("/api/receipts")
def find_receipt() -> Response:
    """«Buscar comprobante»: por el folio que alguien enseña o dicta."""
    actor = current_actor()
    folio = (app.current_event.query_string_parameters or {}).get("folio")
    try:
        found = bootstrap.receipts().by_folio(folio)
    except NotFound:
        logger.info("receipt_lookup", extra={"found": False, "by": actor.user_id})
        raise
    logger.info("receipt_lookup", extra={"found": True, "by": actor.user_id})
    return _json({"receipt": _shareable(found)})


@app.get("/api/receipts/<receipt_id>")
def get_receipt(receipt_id: str) -> Response:
    current_actor()
    return _json({"receipt": _shareable(bootstrap.receipts().get(receipt_id))})


def _shareable(found: Receipt) -> dict[str, Any]:
    """El comprobante con el token de su enlace público, para compartirlo."""
    token = bootstrap.links().receipt_token(found.id)
    return presenters.receipt(found, bootstrap.store_name(), token)


@app.get("/api/customers/<customer_id>/link")
def share_link(customer_id: str) -> Response:
    """El enlace de Mi cuenta del cliente, para compartirlo. Nunca se registra."""
    actor = current_actor()
    link = bootstrap.links().share(customer_id)
    logger.info("link_shared", extra={"customer_id": link.customer.id, "by": actor.user_id})
    return _json({"link": presenters.account_link(link)})


@app.post("/api/customers/<customer_id>/link/rotate")
def rotate_link(customer_id: str) -> Response:
    actor = current_actor()
    link = bootstrap.links().rotate(customer_id)
    logger.info("link_rotated", extra={"customer_id": link.customer.id, "by": actor.user_id})
    return _json({"link": presenters.account_link(link)})


@app.put("/api/customers/<customer_id>/link")
def set_link_state(customer_id: str) -> Response:
    actor = current_actor()
    link = bootstrap.links().set_enabled(customer_id, _body().get("enabled"))
    logger.info(
        "link_state_changed",
        extra={"customer_id": link.customer.id, "enabled": link.enabled, "by": actor.user_id},
    )
    return _json({"link": presenters.account_link(link)})


@app.put("/api/customers/<customer_id>/payday")
def set_payday(customer_id: str) -> Response:
    """Fija, cambia o quita (`frequency: null`) el día de pago de un cliente."""
    actor = current_actor()
    body = _body()
    updated = bootstrap.paydays().set_by_store(
        actor,
        customer_id,
        frequency=body.get("frequency"),
        day=body.get("day"),
        auto_push=body.get("autoPush"),
        consent_confirmed=body.get("consentConfirmed", False),
    )
    logger.info(
        "payday_set",
        extra={
            "customer_id": updated.id,
            "frequency": updated.payday.frequency.value if updated.payday else None,
            "auto_push": updated.auto_push,
            "by": actor.user_id,
        },
    )
    return _json({"customer": presenters.customer(updated, actor)})


@app.post("/api/customers/<customer_id>/payday/push")
def push_payday(customer_id: str) -> Response:
    """«Mandar el cobro ahora» desde «Hoy cobran». No cuenta como intento automático."""
    actor = current_actor()
    charge = bootstrap.paydays().push_now(actor, customer_id)
    logger.info("payday_push_now", extra={"charge_id": charge.id, "by": actor.user_id})
    return _json(_charge_body(presenters.charge(charge)), 201)


@app.get("/api/paydays/today")
def paydays_today() -> Response:
    actor = current_actor()
    return _json(presenters.today_list(bootstrap.paydays().today(), actor))


@app.get("/api/settings")
def get_settings() -> Response:
    """Ajustes del negocio. Solo del dueño."""
    actor = current_actor()
    return _json({"settings": presenters.settings(bootstrap.settings().view(actor))})


@app.put("/api/settings")
def put_settings() -> Response:
    actor = current_actor()
    body = _body()
    updated = bootstrap.settings().update(
        actor,
        public_account_enabled=body.get("publicAccountEnabled"),
        min_partial_cents=body.get("minPartialCents"),
        payday_hour=body.get("paydayHour"),
        payday_retry_hour=body.get("paydayRetryHour"),
        payment_link_enabled=body.get("paymentLinkEnabled"),
        credit_limits_enabled=body.get("creditLimitsEnabled"),
    )
    logger.info(
        "settings_changed",
        extra={
            "public_account_enabled": updated.public_account_enabled,
            "min_partial_cents": updated.min_partial_cents,
            "payday_hour": updated.payday_hour,
            "payday_retry_hour": updated.payday_retry_hour,
            "payment_link_enabled": updated.payment_link_enabled,
            "credit_limits_enabled": updated.credit_limits_enabled,
            "by": actor.user_id,
        },
    )
    return _json({"settings": presenters.settings(updated)})


@app.get("/api/summary")
def summary() -> Response:
    """Corte del día e historial. Solo del dueño."""
    actor = current_actor()
    date = (app.current_event.query_string_parameters or {}).get("date")
    return _json(presenters.summary(bootstrap.summaries().day(actor, date)))


@app.get("/api/dashboard")
def dashboard() -> Response:
    """«Fiado en la calle». Solo del dueño."""
    actor = current_actor()
    return _json(presenters.dashboard(bootstrap.dashboards().get(actor), actor))


@app.get("/api/exceptions")
def list_exceptions() -> Response:
    """Bandeja de excepciones. Solo del dueño."""
    actor = current_actor()
    return _json(presenters.exception_tray(bootstrap.exceptions().tray(actor)))


@app.post("/api/exceptions/<exception_id>/resolve")
def resolve_exception(exception_id: str) -> Response:
    actor = current_actor()
    resolved = bootstrap.exceptions().resolve(actor, exception_id, note=_body().get("note"))
    logger.info("exception_resolved", extra={"reason": resolved.record.reason, "by": actor.user_id})
    return _json({"exception": presenters.exception(resolved)})


@app.post("/api/exceptions/<exception_id>/retry")
def retry_exception(exception_id: str) -> Response:
    """«Reintentar aplicar» un pago que se guardó sin saldar por un choque. Solo del dueño."""
    actor = current_actor()
    bootstrap.payment_recorder().retry_held(actor, exception_id)
    logger.info("held_payment_applied", extra={"by": actor.user_id})
    return _json({"applied": True})


@app.get("/api/events")
def events() -> Response:
    """Novedades para el mostrador. Sin `since` no devuelve historia: solo el
    punto desde el cual preguntar la próxima vez.

    `now` es la hora del servidor: la bocina mide contra ella la edad de cada
    aviso, no contra el reloj del teléfono."""
    current_actor()
    since = (app.current_event.query_string_parameters or {}).get("since")
    # La misma hora que usan los avisos: en local puede ser la del reloj simulado.
    server_now = bootstrap.now()
    if not since:
        moment = datetime.fromtimestamp(server_now, tz=UTC)
        now = moment.strftime("%Y-%m-%dT%H:%M:%SZ")
        return _json({"events": [], "cursor": now, "now": server_now})
    if len(since) > 120 or any(character in since for character in "\n\r\x00"):
        raise ValidationError("El cursor no es válido.", "INVALID_CURSOR")
    found = bootstrap.ledger().list_events(after=since)
    return _json(
        {
            "events": [presenters.event(item) for item in found],
            "cursor": found[-1].cursor if found else since,
            "now": server_now,
        }
    )


# --- Tienda de demostración ---------------------------------------------------------

if bootstrap.demo_mode():
    # Solo el despliegue de demostración carga estas rutas. En cualquier otro, el
    # paquete `fiado.demo` no se importa (y se negaría a cargarse).
    from fiado.demo import routes as demo_routes

    demo_routes.register_api(
        app, logger=logger, json=_json, current_actor=current_actor, body=_body
    )
