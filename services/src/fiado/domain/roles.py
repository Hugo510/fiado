"""Los dos roles del negocio y quién hace una operación."""

from dataclasses import dataclass
from enum import StrEnum

from fiado.domain.errors import Forbidden

MAX_LABEL_LENGTH = 40
OWNER_LABEL = "Dueña"
EMPLOYEE_LABEL = "Empleado"


class Role(StrEnum):
    OWNER = "owner"
    EMPLOYEE = "employee"


@dataclass(frozen=True, slots=True)
class Actor:
    user_id: str
    role: Role
    email: str | None = None
    name: str | None = None
    """El nombre de su cuenta, si lo tiene."""

    @property
    def is_owner(self) -> bool:
        return self.role is Role.OWNER

    @property
    def label(self) -> str:
        """Cómo se le nombra en el tablero: su nombre o su rol. Nunca el correo."""
        clean = " ".join((self.name or "").split())[:MAX_LABEL_LENGTH]
        if clean and "@" not in clean:
            return clean
        return OWNER_LABEL if self.is_owner else EMPLOYEE_LABEL

    def require_owner(self) -> None:
        if not self.is_owner:
            raise Forbidden("Solo el dueño puede hacer esto.")
