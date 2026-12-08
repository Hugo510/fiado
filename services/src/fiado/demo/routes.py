"""Rutas que solo existen en el despliegue de demostración.

Las Lambdas las registran al cargar, y solo si `DEMO_MODE` está activo: en un
despliegue normal este módulo ni siquiera se importa, y API Gateway tampoco
tiene las rutas.
"""

from collections.abc import Callable
from typing import Any

from aws_lambda_powertools import Logger
from aws_lambda_powertools.event_handler import APIGatewayHttpResolver, Response

from fiado.demo_mode import DemoStoreMismatch
from fiado.domain.errors import Forbidden, ValidationError
from fiado.domain.roles import Actor
from fiado.entrypoints import bootstrap, presenters

SIMULATE_ROUTE = "/api/charges/<charge_id>/simulate-payment"
RESET_ROUTE = "/api/demo/reset"
PUBLIC_SIMULATE_ROUTE = "/public/charges/<charge_id>/simulate"

Json = Callable[..., Response]


def register_api(
    app: APIGatewayHttpResolver,
    *,
    logger: Logger,
    json: Json,
    current_actor: Callable[[], Actor],
    body: Callable[[], dict[str, Any]],
) -> None:
    @app.post(SIMULATE_ROUTE)
    def simulate_payment(charge_id: str) -> Response:
        """«Simular que el cliente pagó»: dueña o empleado, sobre un cobro pendiente."""
        actor = current_actor()
        charge = bootstrap.simulate_payment().execute(charge_id)
        logger.info("demo_payment_simulated", extra={"charge_id": charge_id, "by": actor.user_id})
        return json({"charge": presenters.charge(charge)})

    @app.post(RESET_ROUTE)
    def reset_demo() -> Response:
        """«Restablecer la demostración»: solo la dueña, y nombrando el negocio."""
        actor = current_actor()
        if not actor.is_owner:
            raise Forbidden("Solo la dueña puede restablecer la demostración.")
        try:
            report = bootstrap.reset_demo().execute(body().get("storeId"))
        except DemoStoreMismatch:
            raise ValidationError(
                "Para restablecer hay que nombrar el negocio de demostración.",
                "DEMO_STORE_REQUIRED",
            ) from None
        logger.info("demo_reset", extra={"by": actor.user_id, "deleted": report.deleted})
        return json(
            {
                "reset": {
                    "customers": report.seeded.customers,
                    "debts": report.seeded.debts,
                    "payments": report.seeded.payments,
                }
            }
        )


def register_public(
    app: APIGatewayHttpResolver,
    *,
    logger: Logger,
    json: Json,
    token: Callable[[], str | None],
) -> None:
    @app.post(PUBLIC_SIMULATE_ROUTE)
    def simulate_own_payment(charge_id: str) -> Response:
        """El mismo botón en la página del cliente: exige su enlace firmado y cuenta
        en los mismos límites que crear un cobro."""
        found = bootstrap.public_access().act_on_own_charge(
            token(), charge_id, lambda own_id: bootstrap.simulate_payment().execute(own_id)
        )
        logger.info("public_demo_payment_simulated", extra={"charge_id": charge_id})
        return json({"charge": presenters.own_charge(found)})
