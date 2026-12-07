"""Enlaces firmados: forma del token, firma y caducidad por desuso."""

import base64
import hashlib
import hmac
from datetime import date

import pytest

from fiado.domain.links import (
    AccountClaim,
    LinkSigner,
    WeakLinkKey,
    link_idle_expired,
    link_last_activity,
)

KEY = "llave-ficticia-de-enlaces-para-las-pruebas-0001"
SIGNER = LinkSigner(key=KEY, store_id="tienda-demo")


def _expected(message: str) -> str:
    digest = hmac.new(KEY.encode(), message.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def test_el_token_de_cuenta_es_cliente_version_y_firma_hmac_sha256_completa() -> None:
    token = SIGNER.account_token("abc123", 3)

    customer_id, version, signature = token.split(".")
    assert (customer_id, version) == ("abc123", "3")
    assert signature == _expected("cuenta|tienda-demo|abc123|3")
    assert len(signature) == 43, "base64url de 32 bytes, sin relleno"
    assert SIGNER.verify_account(token) == AccountClaim("abc123", 3)


def test_el_token_de_comprobante_no_lleva_version() -> None:
    token = SIGNER.receipt_token("0a1b2c")

    receipt_id, signature = token.split(".")
    assert signature == _expected("comprobante|tienda-demo|0a1b2c")
    assert SIGNER.verify_receipt(token) == receipt_id == "0a1b2c"


def test_el_mismo_enlace_se_puede_volver_a_calcular() -> None:
    assert SIGNER.account_token("abc123", 1) == SIGNER.account_token("abc123", 1)
    assert SIGNER.account_token("abc123", 1) != SIGNER.account_token("abc123", 2)


@pytest.mark.parametrize(
    "tamper",
    [
        lambda t: t.replace("abc123", "abc124"),  # otro cliente con la misma firma
        lambda t: t.replace(".1.", ".2."),  # otra versión con la misma firma
        lambda t: t[:-1] + ("A" if t[-1] != "A" else "B"),  # firma alterada
        lambda t: t[:-5],  # firma recortada
        lambda t: t + "=",
        lambda t: t.replace(".1.", ".01."),
        lambda t: t.replace(".1.", ".-1."),
        lambda t: f" {t}",
        lambda t: "",
        lambda t: None,
        lambda t: 12345,
        lambda t: "a" * 500,
    ],
)
def test_un_token_de_cuenta_alterado_no_pasa(tamper) -> None:
    assert SIGNER.verify_account(tamper(SIGNER.account_token("abc123", 1))) is None


def test_un_token_de_otro_negocio_o_de_otra_llave_no_pasa() -> None:
    other_store = LinkSigner(key=KEY, store_id="otra-tienda")
    other_key = LinkSigner(key=KEY[::-1], store_id="tienda-demo")

    assert SIGNER.verify_account(other_store.account_token("abc123", 1)) is None
    assert SIGNER.verify_account(other_key.account_token("abc123", 1)) is None
    assert SIGNER.verify_receipt(other_store.receipt_token("0a1b2c")) is None


def test_un_token_de_cuenta_no_sirve_como_comprobante_ni_al_reves() -> None:
    assert SIGNER.verify_receipt(SIGNER.account_token("abc123", 1)) is None
    assert SIGNER.verify_account(SIGNER.receipt_token("abc123")) is None
    forged = "abc123." + SIGNER.account_token("abc123", 1).split(".")[2]
    assert SIGNER.verify_receipt(forged) is None


def test_una_llave_corta_se_rechaza() -> None:
    with pytest.raises(WeakLinkKey):
        LinkSigner(key="corta", store_id="tienda-demo")


def test_la_caducidad_cuenta_desde_lo_mas_reciente() -> None:
    created, shared, seen = date(2026, 1, 1), date(2026, 3, 1), date(2026, 2, 1)

    assert link_last_activity(created, None, None) == created
    assert link_last_activity(created, shared, seen) == shared
    assert link_last_activity(created, None, seen) == seen


def test_caduca_al_pasar_los_dias_sin_uso_no_antes() -> None:
    last = date(2026, 1, 1)

    assert not link_idle_expired(last, date(2026, 6, 30), 180)  # día 180
    assert link_idle_expired(last, date(2026, 7, 1), 180)  # día 181
