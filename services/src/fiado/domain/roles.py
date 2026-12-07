"""Los dos roles del negocio y quién hace una operación."""

from dataclasses import dataclass
from enum import StrEnum

from fiado.domain.errors import Forbidden


class Role(StrEnum):
    OWNER = "owner"
    EMPLOYEE = "employee"


@dataclass(frozen=True, slots=True)
class Actor:
    user_id: str
    role: Role
    email: str | None = None

    @property
    def is_owner(self) -> bool:
        return self.role is Role.OWNER

    def require_owner(self) -> None:
        if not self.is_owner:
            raise Forbidden("Solo el dueño puede hacer esto.")
