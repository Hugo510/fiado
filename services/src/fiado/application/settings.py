"""Configuración del negocio: la lee cualquiera de los casos de uso; la cambia el dueño."""

from collections.abc import Callable

from fiado.application.ports import Ledger
from fiado.domain.roles import Actor
from fiado.domain.settings import StoreSettings


class Settings:
    def __init__(self, *, ledger: Ledger, defaults: Callable[[], StoreSettings]) -> None:
        self._ledger = ledger
        self._defaults = defaults

    def current(self) -> StoreSettings:
        """Se lee en cada uso: apagar Mi cuenta surte efecto al instante."""
        return self._ledger.get_settings(self._defaults())

    def min_partial_cents(self) -> int:
        return self.current().min_partial_cents

    def payment_link_enabled(self) -> bool:
        return self.current().payment_link_enabled

    def credit_limits_enabled(self) -> bool:
        return self.current().credit_limits_enabled

    def view(self, actor: Actor) -> StoreSettings:
        actor.require_owner()
        return self.current()

    def update(
        self,
        actor: Actor,
        *,
        public_account_enabled: object,
        min_partial_cents: object,
        payday_hour: object = None,
        payday_retry_hour: object = None,
        payment_link_enabled: object = None,
        credit_limits_enabled: object = None,
    ) -> StoreSettings:
        actor.require_owner()
        updated = self.current().changed(
            public_account_enabled=public_account_enabled,
            min_partial_cents=min_partial_cents,
            payday_hour=payday_hour,
            payday_retry_hour=payday_retry_hour,
            payment_link_enabled=payment_link_enabled,
            credit_limits_enabled=credit_limits_enabled,
        )
        self._ledger.put_settings(updated)
        return updated
