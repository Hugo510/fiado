"""Crea las dos cuentas de prueba de la tienda de demostración en Cognito.

    npm run demo:accounts -- --user-pool-id <id del grupo de usuarios>

Las contraseñas se piden por entrada estándar: primero la de la dueña, después
la del empleado. En una terminal no se muestran al escribir; también pueden
llegar por una tubería, una por línea. Nunca se pasan como argumento, no se
imprimen, no se guardan en ningún archivo y no viajan en ningún correo.

Volver a correrlo cambia las contraseñas de las cuentas que ya existen.
"""

import argparse
import getpass
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, TextIO

OWNER_GROUP = "owner"
EMPLOYEE_GROUP = "employee"
MIN_PASSWORD_LENGTH = 10  # la misma regla que el grupo de usuarios


class InvalidPassword(ValueError):
    """La contraseña no cumple la regla del grupo de usuarios."""


@dataclass(frozen=True, slots=True)
class TestAccount:
    email: str
    name: str
    group: str
    prompt: str


def test_accounts(owner_email: str, employee_email: str) -> tuple[TestAccount, TestAccount]:
    return (
        TestAccount(owner_email, "Dueña de demostración", OWNER_GROUP, "Contraseña de la dueña"),
        TestAccount(
            employee_email, "Empleado de demostración", EMPLOYEE_GROUP, "Contraseña del empleado"
        ),
    )


def check_password(password: str) -> str:
    if (
        len(password) < MIN_PASSWORD_LENGTH
        or not any(character.isdigit() for character in password)
        or not any(character.islower() for character in password)
    ):
        raise InvalidPassword(
            f"La contraseña necesita al menos {MIN_PASSWORD_LENGTH} caracteres, "
            "una minúscula y un número."
        )
    return password


def read_passwords(
    accounts: Sequence[TestAccount],
    stdin: TextIO,
    *,
    ask_hidden: Callable[[str], str] = getpass.getpass,
) -> list[str]:
    """Una contraseña por cuenta, en orden. En terminal, sin eco; si no, una por línea."""
    passwords: list[str] = []
    for account in accounts:
        if stdin.isatty():
            password = ask_hidden(f"{account.prompt}: ")
        else:
            line = stdin.readline()
            if not line:
                raise InvalidPassword(f"Falta por entrada estándar: {account.prompt.lower()}.")
            password = line.rstrip("\r\n")
        passwords.append(check_password(password))
    if len(set(passwords)) != len(passwords):
        raise InvalidPassword("Cada cuenta necesita una contraseña distinta.")
    return passwords


def create_accounts(
    cognito: Any, user_pool_id: str, accounts: Sequence[TestAccount], passwords: Sequence[str]
) -> list[str]:
    """Crea (o actualiza) cada cuenta. Devuelve lo que pasó, sin contraseñas."""
    done: list[str] = []
    for account, password in zip(accounts, passwords, strict=True):
        try:
            cognito.admin_create_user(
                UserPoolId=user_pool_id,
                Username=account.email,
                UserAttributes=[
                    {"Name": "email", "Value": account.email},
                    {"Name": "email_verified", "Value": "true"},
                    {"Name": "name", "Value": account.name},
                ],
                # Sin correo de invitación: no hay contraseña temporal que mandar.
                MessageAction="SUPPRESS",
            )
            outcome = "creada"
        except cognito.exceptions.UsernameExistsException:
            outcome = "ya existía; contraseña cambiada"
        cognito.admin_set_user_password(
            UserPoolId=user_pool_id, Username=account.email, Password=password, Permanent=True
        )
        cognito.admin_add_user_to_group(
            UserPoolId=user_pool_id, Username=account.email, GroupName=account.group
        )
        done.append(f"{account.email} ({account.group}): {outcome}")
    return done


def main(
    argv: Sequence[str] | None = None, *, cognito: Any = None, stdin: TextIO | None = None
) -> int:
    parser = argparse.ArgumentParser(
        prog="demo:accounts",
        description="Crea las cuentas de prueba de la tienda de demostración. "
        "Las contraseñas se piden por entrada estándar.",
    )
    parser.add_argument(
        "--user-pool-id", required=True, help="Grupo de usuarios de la demostración"
    )
    parser.add_argument("--owner-email", default="duena@demo.fiado.example")
    parser.add_argument("--employee-email", default="empleado@demo.fiado.example")
    arguments = parser.parse_args(argv)

    accounts = test_accounts(arguments.owner_email, arguments.employee_email)
    try:
        passwords = read_passwords(accounts, stdin or sys.stdin)
    except InvalidPassword as error:
        print(f"No se creó ninguna cuenta. {error}", file=sys.stderr)
        return 2
    if cognito is None:
        import boto3

        cognito = boto3.client("cognito-idp")
    for line in create_accounts(cognito, arguments.user_pool_id, accounts, passwords):
        print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
