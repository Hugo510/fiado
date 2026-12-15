"""Identidad de desarrollo: dos usuarios ficticios en lugar de Cognito.

En AWS, API Gateway valida el token de Cognito y entrega sus claims al handler
en `requestContext.authorizer.jwt.claims`. Aquí se hace lo mismo con dos tokens
fijos, de modo que los handlers reciben el evento con la misma forma.
"""

import os
import re
from dataclasses import dataclass

from fiado_local.env import require_local


@dataclass(frozen=True, slots=True)
class DevUser:
    token: str
    sub: str
    email: str
    group: str

    def claims(self) -> dict[str, str]:
        return {
            "sub": self.sub,
            "email": self.email,
            "username": self.sub,
            "token_use": "access",
            # API Gateway entrega los grupos de Cognito como texto entre corchetes.
            "cognito:groups": f"[{self.group}]",
        }


@dataclass(frozen=True, slots=True)
class NewDevUser:
    """Una cuenta recién registrada, como las que crea el registro propio en Cognito:
    con correo verificado y sin grupo. Solo existe con el alta de tiendas encendida."""

    token: str

    @property
    def sub(self) -> str:
        return self.token

    def claims(self) -> dict[str, str]:
        return {
            "sub": self.token,
            "email": f"{self.token}@fiado.example",
            "username": self.token,
            "token_use": "access",
        }


_NEW_USER = re.compile(r"dev-nueva-[a-z0-9]{1,24}")

DEV_USERS = (
    DevUser("dev-owner", "dev-owner", "duena@fiado.example", "owner"),
    DevUser("dev-employee", "dev-employee", "empleado@fiado.example", "employee"),
)


class DevIdentity:
    """Autorizador de desarrollo. Se niega a existir fuera del entorno local."""

    def __init__(self) -> None:
        require_local()
        self._by_token = {user.token: user for user in DEV_USERS}

    def authenticate(self, authorization: str | None) -> DevUser | NewDevUser | None:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer":
            return None
        token = token.strip()
        self_service = os.environ.get("SELF_SERVICE_STORES", "") in ("1", "true")
        if self_service and _NEW_USER.fullmatch(token):
            return NewDevUser(token)
        return self._by_token.get(token)
