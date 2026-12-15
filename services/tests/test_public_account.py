"""Mi cuenta: el enlace del cliente, lo que ve y lo que no, y los límites.

Todo en memoria. El recorrido por HTTP con DynamoDB Local está en
tests/e2e/test_mi_cuenta_api.py.
"""

import pytest

from fiado.application.disputes import Disputes
from fiado.application.links import Links
from fiado.application.public_account import PublicAccess
from fiado.application.rate_limits import PUBLIC_READS, RateLimiter
from fiado.application.settings import Settings
from fiado.domain.errors import DomainError, Forbidden, NotFound, TooManyRequests, ValidationError
from fiado.domain.links import LinkSigner
from fiado.domain.settings import StoreSettings
from fiado.entrypoints import presenters
from tests.fakes import DEFAULT_STORE, tampered
from tests.test_fiado_flow import EMPLOYEE, OWNER, World

DAY = 24 * 60 * 60
KEY = "llave-ficticia-de-enlaces-para-las-pruebas-0001"


class Shop:
    """El negocio en memoria más lo que agrega Mi cuenta."""

    def __init__(self, world: World) -> None:
        self.world = world
        world._ids = iter(f"id{n:04d}" for n in range(1, 1000))
        self.ledger = world.ledger
        signer = LinkSigner(key=KEY, store_id=DEFAULT_STORE)
        self.settings = Settings(
            ledger=self.ledger,
            defaults=lambda: StoreSettings(
                store_name="Abarrotes Ficticios", timezone="America/Mexico_City"
            ),
        )
        self.links = Links(
            ledger=self.ledger,
            signer=lambda: signer,
            settings=self.settings,
            clock=lambda: world.now,
        )
        self.public = PublicAccess(
            ledger=self.ledger,
            signer=lambda: signer,
            settings=self.settings,
            limiter=RateLimiter(ledger=self.ledger, clock=lambda: world.now),
            clock=lambda: world.now,
            charges=lambda: world.charges,
            disputes=lambda: self.disputes,
        )
        self.disputes = Disputes(
            ledger=self.ledger,
            clock=lambda: world.now,
            expire_due_of=lambda customer_id: world.charges.expire_due_of(customer_id),
        )

    def customer(self, name: str, phone: str, *amounts: int):
        customer = self.world.customers.register(name=name, phone=phone, consent=True)
        for number, amount in enumerate(amounts, start=1):
            self.world.customers.record_debt(
                EMPLOYEE, customer_id=customer.id, concept=f"Nota {number}", amount_cents=amount
            )
        return customer

    def pay_part(self, customer, cents: int):
        charge = self.world.charges.create(
            EMPLOYEE, customer_id=customer.id, amount_cents=cents, channel="QR"
        )
        self.world.deliver(self.world.pey.pay(charge.pey_reference))
        return next(r for r in self.ledger.receipts.values() if r.charge_id == charge.id)


@pytest.fixture
def shop(world: World) -> Shop:
    return Shop(world)


def _rejection(call) -> tuple[str, str]:
    with pytest.raises(NotFound) as caught:
        call()
    return caught.value.code, str(caught.value)


# --- Qué ve el cliente ---------------------------------------------------------------


def test_el_cliente_ve_solo_lo_suyo(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000, 12_000)
    shop.customer("Chuy Inventado", "5555550199", 99_900)
    receipt = shop.pay_part(lupita, 10_000)
    pending = shop.world.charges.create(
        EMPLOYEE, customer_id=lupita.id, amount_cents=2_500, channel="QR"
    )

    account = shop.public.account(shop.links.share(lupita.id).token)
    view = presenters.public_account(account)

    assert view["store"] == {"name": "Abarrotes Ficticios", "demo": False}
    assert view["customer"] == {
        "firstName": "Lupita",
        "phoneLast4": "0101",
        "balanceCents": 10_000,
        "reservedCents": 2_500,
        "availableCents": 7_500,
        "disputedCents": 0,
        "payday": None,
        "creditLimitCents": None,
        "creditAvailableCents": None,
    }
    assert [(d["concept"], d["amountCents"], d["remainingCents"]) for d in view["debts"]] == [
        ("Nota 2", 12_000, 10_000)
    ]
    assert [(c["id"], c["amountCents"]) for c in view["pendingCharges"]] == [(pending.id, 2_500)]
    assert [(r["folio"], r["amountCents"]) for r in view["receipts"]] == [(receipt.folio, 10_000)]
    text = str(view)
    for hidden in ("5555550101", "Ficticia", "Chuy", "99900", "dev-employee", "5555550199"):
        assert hidden not in text


def test_no_ve_notas_canceladas_ni_quien_anoto(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000, 3_000)
    cancelled = shop.ledger.list_open_debts(lupita.id)[1]
    shop.world.customers.cancel_debt(OWNER, cancelled.id)

    view = presenters.public_account(shop.public.account(shop.links.share(lupita.id).token))

    assert [d["concept"] for d in view["debts"]] == ["Nota 1"]
    assert all("createdBy" not in d and "customerId" not in d for d in view["debts"])


def test_solo_muestra_sus_ultimos_20_pagos(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 100_000)
    for _ in range(22):
        shop.world.now += 60
        shop.pay_part(lupita, 1_000)

    account = shop.public.account(shop.links.share(lupita.id).token)

    assert len(account.receipts) == 20
    assert account.receipts[0].issued_at > account.receipts[-1].issued_at


# --- Un enlace que no sirve responde siempre lo mismo ----------------------------------


def test_todo_enlace_que_no_sirve_responde_igual(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    chuy = shop.customer("Chuy Inventado", "5555550199", 5_000)
    good = shop.links.share(lupita.id).token
    signer = LinkSigner(key=KEY, store_id=DEFAULT_STORE)

    answers = {
        "falso": _rejection(lambda: shop.public.account(tampered(good))),
        "sin token": _rejection(lambda: shop.public.account(None)),
        "cliente que no existe": _rejection(
            lambda: shop.public.account(signer.account_token("noexiste", 1))
        ),
        "versión futura": _rejection(
            lambda: shop.public.account(signer.account_token(lupita.id, 2))
        ),
    }
    shop.links.rotate(lupita.id)
    answers["anulado"] = _rejection(lambda: shop.public.account(good))
    chuy_token = shop.links.share(chuy.id).token
    shop.links.set_enabled(chuy.id, False)
    answers["desactivado"] = _rejection(lambda: shop.public.account(chuy_token))
    shop.links.set_enabled(chuy.id, True)
    shop.world.now += 181 * DAY
    answers["caducado"] = _rejection(lambda: shop.public.account(chuy_token))

    assert set(answers.values()) == {
        ("LINK_INVALID", "Este enlace no sirve. Pide un enlace nuevo en la tienda.")
    }, answers


def test_una_firma_falsa_no_llega_a_leer_la_base(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    token = shop.links.share(lupita.id).token
    reads_before = shop.ledger.reads

    for fake in (tampered(token), "x.1.y", "", None, token.replace(lupita.id, "id9999")):
        _rejection(lambda fake=fake: shop.public.account(fake))

    assert shop.ledger.reads == reads_before
    assert shop.ledger.hits == {} and shop.ledger.settings is None


def test_anular_deja_sin_acceso_al_instante_y_el_enlace_nuevo_abre(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    old = shop.links.share(lupita.id).token
    assert shop.public.account(old).customer.id == lupita.id

    new = shop.links.rotate(lupita.id).token

    assert new != old
    _rejection(lambda: shop.public.account(old))
    assert shop.public.account(new).customer.id == lupita.id
    assert shop.links.share(lupita.id).token == new, "compartir otra vez no lo cambia"


def test_desactivar_y_volver_a_activar_el_mismo_enlace(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    token = shop.links.share(lupita.id).token

    assert shop.links.set_enabled(lupita.id, False).enabled is False
    _rejection(lambda: shop.public.account(token))
    assert shop.links.set_enabled(lupita.id, True).token == token
    assert shop.public.account(token).customer.id == lupita.id
    with pytest.raises(ValidationError):
        shop.links.set_enabled(lupita.id, "no")


def test_el_dueno_apaga_mi_cuenta_para_todo_el_negocio(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    token = shop.links.share(lupita.id).token

    shop.settings.update(OWNER, public_account_enabled=False, min_partial_cents=None)

    _rejection(lambda: shop.public.account(token))
    assert shop.links.share(lupita.id).public_account_enabled is False
    shop.settings.update(OWNER, public_account_enabled=True, min_partial_cents=None)
    assert shop.public.account(token).customer.id == lupita.id


# --- Caducidad por desuso ---------------------------------------------------------------


def test_abrirlo_lo_mantiene_vivo_y_compartirlo_revive_uno_caducado(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    token = shop.links.share(lupita.id).token

    shop.world.now += 170 * DAY
    shop.public.account(token)  # lo abre el día 170
    shop.world.now += 170 * DAY
    shop.public.account(token)  # día 340: sigue vivo porque se abrió hace 170
    shop.world.now += 181 * DAY
    _rejection(lambda: shop.public.account(token))  # 181 días sin abrirse ni compartirse

    assert shop.links.share(lupita.id).token == token
    assert shop.public.account(token).customer.id == lupita.id


def test_la_ultima_apertura_se_escribe_una_vez_al_dia(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    token = shop.links.share(lupita.id).token

    for _ in range(5):
        shop.public.account(token)
    assert shop.ledger.link_seen_writes == 1

    shop.world.now += DAY
    shop.public.account(token)
    assert shop.ledger.link_seen_writes == 2


# --- Límites -----------------------------------------------------------------------------


def test_el_limite_de_lecturas_corta_y_dice_cuanto_esperar(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    chuy = shop.customer("Chuy Inventado", "5555550199", 5_000)
    token = shop.links.share(lupita.id).token
    shop.world.now -= shop.world.now % 60  # inicio de una ventana
    shop.world.now += 20

    for _ in range(PUBLIC_READS.max_calls):
        shop.public.account(token)
    with pytest.raises(TooManyRequests) as caught:
        shop.public.account(token)

    assert caught.value.retry_after == 40 and caught.value.code == "RATE_LIMITED"
    assert shop.public.account(shop.links.share(chuy.id).token), "el límite es por cliente"
    shop.world.now += 40
    assert shop.public.account(token), "la ventana siguiente empieza de cero"


def test_un_enlace_anulado_no_gasta_el_limite_del_cliente(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    old = shop.links.share(lupita.id).token
    new = shop.links.rotate(lupita.id).token

    for _ in range(PUBLIC_READS.max_calls + 5):
        _rejection(lambda: shop.public.account(old))

    assert shop.public.account(new).customer.id == lupita.id


# --- Comprobantes ---------------------------------------------------------------------------


def test_el_cliente_abre_su_comprobante_completo_y_no_el_de_otro(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000, 12_000)
    chuy = shop.customer("Chuy Inventado", "5555550199", 5_000)
    mine = shop.pay_part(lupita, 10_000)
    theirs = shop.pay_part(chuy, 5_000)
    token = shop.links.share(lupita.id).token

    view = presenters.own_receipt(shop.public.receipt(token, mine.id))

    assert (view["folio"], view["amountCents"], view["balanceAfterCents"]) == (
        mine.folio,
        10_000,
        10_000,
    )
    assert view["lines"] == [
        {"concept": "Nota 1", "cents": 8_000},
        {"concept": "Nota 2", "cents": 2_000},
    ]
    assert view["shareToken"] == shop.links.receipt_token(mine.id)
    missing = _rejection(lambda: shop.public.receipt(token, "0000000000aaaaaaaaaaaa"))
    assert _rejection(lambda: shop.public.receipt(token, theirs.id)) == missing
    assert missing[0] == "RECEIPT_NOT_FOUND"


def test_la_comprobacion_publica_devuelve_solo_lo_minimo(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000, 12_000)
    receipt = shop.pay_part(lupita, 10_000)

    view = presenters.verified_receipt(
        shop.public.verify_receipt(shop.links.receipt_token(receipt.id))
    )

    assert view == {
        "folio": receipt.folio,
        "issuedAt": receipt.issued_at,
        "amountCents": 10_000,
        "storeName": "Abarrotes Ficticios",
        "customerFirstName": "Lupita",
        "channel": "QR",
        "late": False,
        "demo": False,
    }


def test_un_comprobante_inventado_puede_ser_falso(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    receipt = shop.pay_part(lupita, 8_000)
    signer = LinkSigner(key=KEY, store_id=DEFAULT_STORE)
    good = shop.links.receipt_token(receipt.id)
    reads_before = shop.ledger.reads

    answers = {
        _rejection(lambda: shop.public.verify_receipt(tampered(good))),
        _rejection(lambda: shop.public.verify_receipt(None)),
        _rejection(lambda: shop.public.verify_receipt(shop.links.share(lupita.id).token)),
        _rejection(lambda: shop.public.verify_receipt(signer.receipt_token("noexiste01"))),
    }

    assert answers == {("RECEIPT_NOT_FOUND", "No encontramos este comprobante. Puede ser falso.")}
    assert shop.ledger.reads == reads_before + 1, "solo `share` leyó al cliente"


def test_el_enlace_de_un_comprobante_sigue_sirviendo_aunque_se_anule_la_cuenta(
    shop: Shop,
) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 8_000)
    receipt = shop.pay_part(lupita, 8_000)
    token = shop.links.receipt_token(receipt.id)

    shop.links.rotate(lupita.id)
    shop.links.set_enabled(lupita.id, False)

    assert shop.public.verify_receipt(token).receipt.id == receipt.id


# --- Ajustes ---------------------------------------------------------------------------------


def test_los_ajustes_son_solo_del_dueno(shop: Shop) -> None:
    with pytest.raises(Forbidden):
        shop.settings.view(EMPLOYEE)
    with pytest.raises(Forbidden):
        shop.settings.update(EMPLOYEE, public_account_enabled=False, min_partial_cents=None)

    assert shop.settings.view(OWNER).public_account_enabled is True


@pytest.mark.parametrize("bad", [99, 100_001, "1000", 10.5, True])
def test_el_abono_minimo_se_valida(shop: Shop, bad: object) -> None:
    with pytest.raises(ValidationError) as caught:
        shop.settings.update(OWNER, public_account_enabled=None, min_partial_cents=bad)
    assert caught.value.code == "INVALID_MIN_PARTIAL"


def test_cambiar_un_ajuste_no_toca_el_otro(shop: Shop) -> None:
    shop.settings.update(OWNER, public_account_enabled=False, min_partial_cents=None)
    updated = shop.settings.update(OWNER, public_account_enabled=None, min_partial_cents=2_000)

    assert (updated.public_account_enabled, updated.min_partial_cents) == (False, 2_000)
    assert shop.settings.min_partial_cents() == 2_000


def test_el_enlace_de_un_cliente_que_no_existe(shop: Shop) -> None:
    for call in (shop.links.share, shop.links.rotate):
        with pytest.raises(DomainError) as caught:
            call("noexiste")
        assert caught.value.code == "CUSTOMER_NOT_FOUND"


# --- Mi cuenta no barre el negocio ---------------------------------------------------


def test_mi_cuenta_solo_vence_los_cobros_de_ese_cliente(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 4_500)
    ramon = shop.customer("Ramón Ficticio", "5555550102", 3_000)
    world = shop.world
    hers = world.charges.create(EMPLOYEE, customer_id=lupita.id, amount_cents=4_500, channel="QR")
    his = world.charges.create(EMPLOYEE, customer_id=ramon.id, amount_cents=3_000, channel="QR")
    token = shop.links.share(lupita.id).token
    world.now += 3_600  # los dos cobros ya vencieron

    account = shop.public.account(token)

    assert account.customer.available_cents == 4_500, "lo suyo quedó libre"
    assert shop.ledger.charges[hers.id].status.value == "EXPIRED"
    assert shop.ledger.charges[his.id].status.value == "PENDING", "el de otro cliente no se toca"
    assert shop.ledger.customers[ramon.id].reserved_cents == 3_000


def test_pagar_desde_mi_cuenta_tampoco_vence_cobros_ajenos(shop: Shop) -> None:
    lupita = shop.customer("Lupita Ficticia", "5555550101", 4_500)
    ramon = shop.customer("Ramón Ficticio", "5555550102", 3_000)
    world = shop.world
    his = world.charges.create(EMPLOYEE, customer_id=ramon.id, amount_cents=3_000, channel="QR")
    token = shop.links.share(lupita.id).token
    world.now += 3_600

    shop.public.pay(token, channel="QR", everything=True)

    assert shop.ledger.charges[his.id].status.value == "PENDING"
