"""Identidad de desarrollo: dos usuarios ficticios en lugar de Cognito.

En AWS, API Gateway valida el token de Cognito y entrega sus claims al handler
en `requestContext.authorizer.jwt.claims`. Aquí se hace lo mismo con dos tokens
fijos, de modo que los handlers reciben el evento con la misma forma.
"""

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


DEV_USERS = (
    DevUser("dev-owner", "dev-owner", "duena@fiado.example", "owner"),
    DevUser("dev-employee", "dev-employee", "empleado@fiado.example", "employee"),
)


class DevIdentity:
    """Autorizador de desarrollo. Se niega a existir fuera del entorno local."""

    def __init__(self) -> None:
        require_local()
        self._by_token = {user.token: user for user in DEV_USERS}

    def authenticate(self, authorization: str | None) -> DevUser | None:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer":
            return None
        return self._by_token.get(token.strip())
