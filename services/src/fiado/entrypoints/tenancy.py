"""De qué negocio es la petición que se está atendiendo.

Una instalación nace con un negocio fijo (`STORE_ID`). Con el alta de tiendas
encendida conviven más: cada petición fija el suyo al entrar, a partir de quien
llama y nunca de lo que mande en el cuerpo o en la dirección, y los casos de
uso se arman por negocio. Sin nada fijado, es el de la instalación.
"""

import os
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar

SELF_SERVICE_VARIABLE = "SELF_SERVICE_STORES"

_current: ContextVar[str | None] = ContextVar("fiado_store_id", default=None)


def self_service_enabled() -> bool:
    """El interruptor del alta de tiendas. Apagado si no se enciende al desplegar."""
    return os.environ.get(SELF_SERVICE_VARIABLE, "").strip().lower() in {"1", "true"}


def installation_store_id() -> str:
    return os.environ["STORE_ID"]


def current_store_id() -> str:
    return _current.get() or installation_store_id()


def is_installation_store() -> bool:
    """Si se atiende al negocio de la instalación. Sin nada fijado, siempre es ese."""
    chosen = _current.get()
    return chosen is None or chosen == os.environ.get("STORE_ID")


@contextmanager
def use_store(store_id: str | None) -> Iterator[None]:
    """Atiende lo de adentro como ese negocio. `None` deja el de la instalación."""
    token = _current.set(store_id)
    try:
        yield
    finally:
        _current.reset(token)


class per_store[T]:  # noqa: N801 - se usa como decorador, igual que `cache`
    """Como `functools.cache`, con una instancia por negocio."""

    def __init__(self, factory: Callable[[], T]) -> None:
        self._factory = factory
        self._built: dict[str, T] = {}
        self.__name__ = getattr(factory, "__name__", "per_store")
        self.__doc__ = factory.__doc__

    def __call__(self) -> T:
        store_id = _current.get() or os.environ.get("STORE_ID", "")
        try:
            return self._built[store_id]
        except KeyError:
            built = self._built[store_id] = self._factory()
            return built

    def cache_clear(self) -> None:
        self._built.clear()
