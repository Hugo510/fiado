"""Pago de demostración: «Simular que el cliente pagó».

No inventa otro camino para el dinero: arma el aviso que mandaría pey y lo
entrega al mismo caso de uso que registra un pago real, con `source = DEMO`.
Las notas bajan, nace el comprobante (marcado «de demostración») y el
mostrador se entera, igual que con un pago de verdad. No se mueve dinero.
"""

from collections.abc import Callable

from fiado.application.ports import Ledger, PaymentSource
from fiado.application.record_payments import RecordPeyPayments
from fiado.domain.charges import Charge, ChargeStatus
from fiado.domain.errors import Conflict, NotFound
from fiado.domain.payments import PaymentNotification

DEMO_TRANSACTION_PREFIX = "DEMO-"


class SimulatePayment:
    def __init__(
        self,
        *,
        ledger: Ledger,
        recorder: RecordPeyPayments,
        store_id: str,
        api_key_id: Callable[[], str | None],
        clock: Callable[[], int],
        new_token: Callable[[], str],
    ) -> None:
        self._ledger = ledger
        self._recorder = recorder
        self._store_id = store_id
        self._api_key_id = api_key_id
        self._clock = clock
        self._new_token = new_token

    def execute(self, charge_id: str, *, amount_cents: int | None = None) -> Charge:
        """Paga un cobro pendiente como lo haría el cliente. `amount_cents` distinto
        al del cobro deja el pago en «Por revisar», igual que uno real."""
        charge = self._ledger.get_charge(charge_id)
        if charge is None:
            raise NotFound("No encontramos ese cobro.", "CHARGE_NOT_FOUND")
        now = self._clock()
        if charge.status is not ChargeStatus.PENDING or charge.should_expire(now):
            raise Conflict("Ese cobro ya no está pendiente.", "CHARGE_NOT_PENDING")
        payment = PaymentNotification(
            transaction_id=f"{DEMO_TRANSACTION_PREFIX}{self._new_token()}",
            channel=charge.channel,
            amount_cents=charge.amount_cents if amount_cents is None else amount_cents,
            pey_reference=charge.pey_reference,
            api_key_id=self._api_key_id(),
            date_paid=now,
            store_id=self._store_id,
            charge_id=charge.id,
            demo=True,
        )
        self._recorder.execute([payment], source=PaymentSource.DEMO)
        return self._ledger.get_charge(charge_id) or charge
