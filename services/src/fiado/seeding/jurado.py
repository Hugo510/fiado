"""Carga «Tienda El Girasol» en la tienda real desplegada, para enseñarla al jurado.

    npm run seed:jurado -- --user-pool-id <id del grupo de usuarios>

Escribe con el mismo dominio que la aplicación (los casos de uso de anotar,
poner en duda, cerrar por fuera, fijar el día de pago y el límite), directo en
la tabla, con las credenciales de AWS de la terminal. No pasa por la API: así
las notas llevan fechas pasadas, no hace falta la contraseña de la dueña y no
se llama a pey.

No toca lo que ya hay: solo agrega. Un cliente cuyo celular ya existe se
salta, así que volver a correrlo no duplica nada. No registra pagos: en una
tienda real un pago solo nace de un aviso de pey. Lo que pide dinero se deja
listo y se dice al final.

El grupo de usuarios sirve para saber quién es la dueña (y un empleado, si
hay): lo sembrado queda a su nombre, igual que si lo hubieran anotado ellos.
"""

import argparse
import os
import sys
from collections.abc import Sequence
from typing import Any

from fiado.domain.roles import Actor, Role
from fiado.seeding.girasol import CUSTOMERS, STORE_NAME, SeedReport

OWNER_GROUP = "owner"
EMPLOYEE_GROUP = "employee"
DATA_STACK = "FiadoData"
TABLE_TYPES = ("AWS::DynamoDB::GlobalTable", "AWS::DynamoDB::Table")


class SeedProblem(RuntimeError):
    """Algo del despliegue no está como hace falta; el mensaje dice qué."""


def _first_member(cognito: Any, user_pool_id: str, group: str, role: Role) -> Actor | None:
    page = cognito.list_users_in_group(UserPoolId=user_pool_id, GroupName=group, Limit=10)
    for user in page.get("Users", []):
        attributes = {a["Name"]: a["Value"] for a in user.get("Attributes", [])}
        subject = attributes.get("sub")
        if subject and user.get("Enabled", True):
            return Actor(subject, role, name=attributes.get("name") or None)
    return None


def find_actors(cognito: Any, user_pool_id: str) -> tuple[Actor, Actor]:
    """La dueña y quien anota en el mostrador. Sin empleado, anota la dueña."""
    owner = _first_member(cognito, user_pool_id, OWNER_GROUP, Role.OWNER)
    if owner is None:
        raise SeedProblem(
            f"El grupo de usuarios {user_pool_id} no tiene a nadie en el grupo «{OWNER_GROUP}»."
        )
    employee = _first_member(cognito, user_pool_id, EMPLOYEE_GROUP, Role.EMPLOYEE)
    return owner, employee or owner


def find_table(cloudformation: Any, stack: str) -> str:
    found = cloudformation.describe_stack_resources(StackName=stack)["StackResources"]
    tables = [r["PhysicalResourceId"] for r in found if r["ResourceType"] in TABLE_TYPES]
    if len(tables) != 1:
        raise SeedProblem(f"No encontré la tabla en el stack {stack}. Pásala con --table-name.")
    return tables[0]


def render(report: SeedReport, store_id: str) -> list[str]:
    lines = [
        f"[seed:jurado] Negocio «{store_id}»: {report.customers} clientes y "
        f"{report.debts} notas nuevas. No se registró ningún pago ni se llamó a pey."
    ]
    if report.skipped:
        lines.append("  Ya existían y no se tocaron: " + ", ".join(report.skipped) + ".")
    if report.pending:
        lines.append("  Falta, con dinero de verdad:")
        lines.extend(f"   - {item}" for item in report.pending)
    return lines


def main(
    argv: Sequence[str] | None = None, *, cognito: Any = None, cloudformation: Any = None
) -> int:
    parser = argparse.ArgumentParser(
        prog="seed:jurado",
        description=f"Carga los datos de ejemplo de «{STORE_NAME}» en la tienda desplegada, "
        "sin tocar lo que ya hay. Todo es ficticio: "
        + ", ".join(name for name, _ in CUSTOMERS)
        + ".",
    )
    parser.add_argument("--user-pool-id", required=True, help="Grupo de usuarios de la tienda")
    parser.add_argument("--store-id", default="main", help="Negocio (por omisión, main)")
    parser.add_argument("--stack", default=DATA_STACK, help="Stack de datos (FiadoData)")
    parser.add_argument("--table-name", help="Tabla, si no se quiere buscar en el stack")
    arguments = parser.parse_args(argv)

    if os.environ.get("DEMO_MODE"):
        print(
            "La tienda de demostración se siembra sola: usa «Restablecer la demostración».",
            file=sys.stderr,
        )
        return 2
    try:
        if cognito is None or (cloudformation is None and not arguments.table_name):
            import boto3

            cognito = cognito or boto3.client("cognito-idp")
            cloudformation = cloudformation or boto3.client("cloudformation")
        owner, employee = find_actors(cognito, arguments.user_pool_id)
        table = arguments.table_name or find_table(cloudformation, arguments.stack)
    except SeedProblem as problem:
        print(f"No se sembró nada. {problem}", file=sys.stderr)
        return 2

    os.environ["TABLE_NAME"] = table
    os.environ["STORE_ID"] = arguments.store_id
    from fiado.entrypoints import bootstrap

    report = bootstrap.jurado_seed(owner, employee).execute()
    for line in render(report, arguments.store_id):
        print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
