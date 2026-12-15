"""Límite de crédito de punta a punta: HTTP y las condiciones reales de DynamoDB Local."""

import threading

import pytest

from fiado.domain.debts import new_debt
from fiado.domain.errors import Conflict, CreditLimitExceeded
from fiado.infrastructure.dynamodb_ledger import DynamoDbLedger
from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api, simulator  # noqa: F401
from tests.fakes import FAKE_NOW

pytestmark = pytest.mark.integration


def _limit(api: Api, customer_id: str, cents: int | None, who: str = OWNER):  # noqa: F811
    return api.call(
        "PUT", f"/api/customers/{customer_id}/credit-limit", who, {"creditLimitCents": cents}
    )


def _note(api: Api, customer_id: str, cents: int, who: str = EMPLOYEE):  # noqa: F811
    return api.post(
        "/api/debts", {"customerId": customer_id, "concept": "Pan", "amountCents": cents}, who
    )


def _customer(api: Api, customer_id: str, who: str = EMPLOYEE) -> dict:  # noqa: F811
    _, body = api.get("/api/customers", who)
    return next(c for c in body["customers"] if c["id"] == customer_id)


def test_la_duena_fija_el_limite_y_el_empleado_no_puede_pasarlo(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(30_000)
    assert _customer(api, customer_id)["creditLimitCents"] is None

    status, body = _limit(api, customer_id, 50_000, EMPLOYEE)
    assert (status, body["code"]) == (403, "FORBIDDEN")
    assert _limit(api, customer_id, 50)[1]["code"] == "INVALID_CREDIT_LIMIT"
    status, body = _limit(api, customer_id, 50_000)
    assert status == 200, body
    assert body["customer"]["creditAvailableCents"] == 20_000

    status, body = _note(api, customer_id, 20_001)
    assert status == 409
    assert body == {
        "code": "CREDIT_LIMIT_EXCEEDED",
        "message": "Pasa el límite. Le quedan $200.00.",
    }
    assert api.balance(customer_id) == 30_000

    assert _note(api, customer_id, 20_000)[0] == 201
    seen = _customer(api, customer_id)
    assert (seen["creditAvailableCents"], seen["nearCreditLimit"]) == (0, True)

    # La dueña lo sube y vuelve a caber; lo quita y ya no hay tope.
    assert _limit(api, customer_id, 60_000)[0] == 200
    assert _note(api, customer_id, 10_000)[0] == 201
    assert _limit(api, customer_id, None)[1]["customer"]["creditLimitCents"] is None
    assert _note(api, customer_id, 500_000)[0] == 201


def test_apagar_el_interruptor_en_ajustes_deja_de_aplicar_el_limite(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(10_000)
    _limit(api, customer_id, 10_000)
    assert _note(api, customer_id, 100)[0] == 409
    assert api.get("/api/me")[1]["store"]["creditLimitsEnabled"] is True

    status, body = api.call("PUT", "/api/settings", OWNER, {"creditLimitsEnabled": False})
    assert status == 200 and body["settings"]["creditLimitsEnabled"] is False

    assert _note(api, customer_id, 100)[0] == 201
    assert api.get("/api/me")[1]["store"]["creditLimitsEnabled"] is False
    # Mi cuenta tampoco lo muestra mientras esté apagado.
    link = api.get(f"/api/customers/{customer_id}/link", OWNER)[1]["link"]
    public = api.call("GET", "/public/account", link["token"])[1]
    assert public["customer"]["creditLimitCents"] is None


def test_mi_cuenta_muestra_el_limite_y_lo_disponible(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(12_000)
    _limit(api, customer_id, 50_000)
    link = api.get(f"/api/customers/{customer_id}/link", OWNER)[1]["link"]

    status, public = api.call("GET", "/public/account", link["token"])

    assert status == 200, public
    assert public["customer"]["creditLimitCents"] == 50_000
    assert public["customer"]["creditAvailableCents"] == 38_000


def test_dos_notas_al_mismo_tiempo_no_pasan_juntas_el_limite(api: Api, dynamodb_table) -> None:  # noqa: F811
    """Cada nota cabe sola y las dos juntas no: la condición de DynamoDB deja pasar una."""
    client, table = dynamodb_table
    for attempt in range(10):
        customer_id, _ = api.customer_with_debts(40_000)
        _limit(api, customer_id, 100_000)
        barrier = threading.Barrier(2)
        results: list[str] = []

        def write(n: int) -> None:
            ledger = DynamoDbLedger(client=client, table_name=table, store_id="tienda-demo")
            debt = new_debt(
                debt_id=f"simultanea-{attempt}-{n}",  # noqa: B023
                customer_id=customer_id,  # noqa: B023
                concept="Despensa",
                amount_cents=35_000,
                created_by="dev-employee",
                now=FAKE_NOW,
            )
            barrier.wait()  # noqa: B023
            try:
                ledger.add_debt(debt)
                results.append("anotada")  # noqa: B023
            except CreditLimitExceeded as error:
                results.append(f"límite:{error.available_cents}")  # noqa: B023
            except Conflict:
                results.append("conflicto")  # noqa: B023

        threads = [threading.Thread(target=write, args=(n,)) for n in (1, 2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        assert sorted(results) == ["anotada", "límite:25000"], results
        assert api.balance(customer_id) == 75_000


def test_la_condicion_frena_aunque_la_lectura_previa_diga_que_cabe(dynamodb_table) -> None:
    """La regla no depende de la validación previa: se escribe con un saldo leído viejo."""
    from fiado.domain.customers import new_customer

    client, table = dynamodb_table
    ledger = DynamoDbLedger(client=client, table_name=table, store_id="tienda-demo")
    customer = new_customer(
        customer_id="lupita", name="Lupita Ficticia", phone="5555550101", consent=True, now=FAKE_NOW
    )
    ledger.add_customer(customer)
    ledger.set_credit_limit(customer.id, 10_000)

    def debt(n: int, cents: int):
        return new_debt(
            debt_id=f"nota-{n}",
            customer_id=customer.id,
            concept="Pan",
            amount_cents=cents,
            created_by="dev-owner",
            now=FAKE_NOW + n,
        )

    ledger.add_debt(debt(1, 6_000))

    class StaleReads(DynamoDbLedger):
        """Lee al cliente como estaba antes de la primera nota, una sola vez."""

        stale = True

        def get_customer(self, customer_id: str):
            current = super().get_customer(customer_id)
            if self.stale and current is not None:
                self.stale = False
                from dataclasses import replace

                return replace(current, balance_cents=0, oldest_open_debt_at=None)
            return current

    stale = StaleReads(client=client, table_name=table, store_id="tienda-demo")
    with pytest.raises(CreditLimitExceeded) as error:
        stale.add_debt(debt(2, 6_000))

    assert error.value.available_cents == 4_000
    assert ledger.get_customer(customer.id).balance_cents == 6_000
    assert ledger.get_debt("nota-2") is None
