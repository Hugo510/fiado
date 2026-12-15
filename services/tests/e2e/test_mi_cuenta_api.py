"""Mi cuenta de punta a punta en local: HTTP, DynamoDB Local y el simulador de pey.

La tienda comparte el enlace con su sesión; el cliente entra sin sesión, solo
con el token de su enlace en `Authorization`. Aquí se comprueba lo que promete
la sección 6.4: una sola respuesta para todo enlace que no sirve, límites que
cortan, nada en caché y ningún dato personal en los registros.
"""

import json
import urllib.error
import urllib.request

import pytest

from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api, emit, simulator  # noqa: F401
from tests.fakes import tampered

pytestmark = pytest.mark.integration
INVALID = {
    "code": "LINK_INVALID",
    "message": "Este enlace no sirve. Pide un enlace nuevo en la tienda.",
}


def _public(api: Api, path: str, token: str | None):  # noqa: F811
    """Llama una ruta pública y devuelve estado, cuerpo y encabezados."""
    request = urllib.request.Request(
        f"{api.base}{path}", headers={"authorization": f"Bearer {token}"} if token else {}
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read()), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), dict(error.headers)


def _link(api: Api, customer_id: str, who: str = EMPLOYEE) -> dict:  # noqa: F811
    status, body = api.get(f"/api/customers/{customer_id}/link", who)
    assert status == 200, body
    return body["link"]


def _pay_part(api: Api, emit, customer_id: str, cents: int) -> dict:  # noqa: F811
    charge = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": cents, "channel": "QR"}
    )[1]["charge"]
    assert emit("normal", charge) == ["RECORDED"]
    paid = api.get(f"/api/charges/{charge['id']}")[1]
    # La cuenta regresiva de la web usa la hora del servidor, no la del teléfono.
    assert isinstance(paid["serverTime"], int) and paid["serverTime"] >= charge["createdAt"]
    receipt_id = paid["charge"]["receiptId"]
    return api.get(f"/api/receipts/{receipt_id}")[1]["receipt"]


def test_el_cliente_abre_su_enlace_sin_sesion_y_ve_solo_lo_suyo(api: Api, emit, capfd) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000, 12_000)
    api.post("/api/customers", {"name": "Chuy Inventado", "phone": "5555550199", "consent": True})
    receipt = _pay_part(api, emit, customer_id, 10_000)
    link = _link(api, customer_id)
    assert link["path"] == f"/mi-cuenta/#t={link['token']}" and link["enabled"] is True

    status, account, headers = _public(api, "/public/account", link["token"])

    assert status == 200, account
    assert headers["cache-control"] == "no-store" and headers["referrer-policy"] == "no-referrer"
    assert account["store"] == {"name": "Mi negocio", "demo": False}
    assert account["customer"] == {
        "firstName": "Lupita",
        "phoneLast4": "0101",
        "balanceCents": 10_000,
        "reservedCents": 0,
        "availableCents": 10_000,
        "disputedCents": 0,
        "payday": None,
        "creditLimitCents": None,
        "creditAvailableCents": None,
    }
    assert [(d["concept"], d["remainingCents"]) for d in account["debts"]] == [("Nota 2", 10_000)]
    assert [r["folio"] for r in account["receipts"]] == [receipt["folio"]]
    text = json.dumps(account, ensure_ascii=False)
    for hidden in ("5555550101", "Ficticia", "Chuy", "5555550199", "dev-employee"):
        assert hidden not in text

    # Su comprobante completo, y la comprobación pública con lo mínimo.
    status, own, _ = _public(api, f"/public/receipts/{receipt['id']}", link["token"])
    assert status == 200 and own["receipt"]["balanceAfterCents"] == 10_000
    assert own["receipt"]["shareToken"] == receipt["shareToken"]
    status, verified, headers = _public(api, "/public/receipt", receipt["shareToken"])
    assert status == 200 and headers["cache-control"] == "no-store"
    assert verified["receipt"] == {
        "folio": receipt["folio"],
        "issuedAt": receipt["issuedAt"],
        "amountCents": 10_000,
        "storeName": "Mi negocio",
        "customerFirstName": "Lupita",
        "channel": "QR",
        "demo": False,
        "late": False,
    }

    # En los registros no hay tokens, celulares ni nombres.
    logged = "".join(capfd.readouterr())
    assert "public_account_read" in logged and customer_id in logged
    for secret in (link["token"], receipt["shareToken"], "5555550101", "Lupita", "Ficticia"):
        assert secret not in logged


def test_todo_enlace_que_no_sirve_responde_el_mismo_404(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000)
    other_id, _ = api.customer_with_debts(5_000)
    old = _link(api, customer_id)["token"]
    other = _link(api, other_id)["token"]
    assert _public(api, "/public/account", old)[0] == 200

    status, rotated = api.post(f"/api/customers/{customer_id}/link/rotate")
    assert status == 200 and rotated["link"]["token"] != old
    status, disabled = api.call("PUT", f"/api/customers/{other_id}/link", OWNER, {"enabled": False})
    assert status == 200 and disabled["link"]["enabled"] is False

    answers = [
        _public(api, "/public/account", old),  # anulado
        _public(api, "/public/account", other),  # desactivado
        _public(api, "/public/account", tampered(old)),  # falso
        _public(api, "/public/account", None),  # sin token
        _public(api, "/public/account", "no-es-un-token"),
        _public(api, "/public/receipts/0000000000aaaaaaaaaaaa", old),
    ]

    for status, body, headers in answers:
        assert (status, body) == (404, INVALID)
        assert headers["cache-control"] == "no-store"
    # El enlace nuevo abre al instante; el desactivado vuelve al reactivarlo.
    assert _public(api, "/public/account", rotated["link"]["token"])[0] == 200
    api.call("PUT", f"/api/customers/{other_id}/link", EMPLOYEE, {"enabled": True})
    assert _public(api, "/public/account", other)[0] == 200


def test_un_recurso_de_otro_cliente_responde_igual_que_uno_inexistente(api: Api, emit) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000)
    other_id, _ = api.customer_with_debts(5_000)
    theirs = _pay_part(api, emit, other_id, 5_000)
    token = _link(api, customer_id)["token"]

    foreign = _public(api, f"/public/receipts/{theirs['id']}", token)
    missing = _public(api, "/public/receipts/0000000000aaaaaaaaaaaa", token)

    assert foreign[:2] == missing[:2]
    assert foreign[0] == 404 and foreign[1]["code"] == "RECEIPT_NOT_FOUND"
    # Un comprobante inventado, o el token de la cuenta en lugar del suyo: puede ser falso.
    for fake in (tampered(theirs["shareToken"]), token, None):
        status, body, _ = _public(api, "/public/receipt", fake)
        assert (status, body["code"]) == (404, "RECEIPT_NOT_FOUND")
        assert body["message"] == "No encontramos este comprobante. Puede ser falso."


def test_el_limite_de_lecturas_corta_con_429_y_el_tiempo_de_espera(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000)
    other_id, _ = api.customer_with_debts(5_000)
    token = _link(api, customer_id)["token"]

    statuses = [_public(api, "/public/account", token) for _ in range(125)]

    cut = [answer for answer in statuses if answer[0] == 429]
    # Dos ventanas de un minuto como mucho: 120 lecturas pasan y el resto se corta.
    assert len(cut) >= 5 and all(answer[0] in (200, 429) for answer in statuses)
    status, body, headers = cut[0]
    assert body["code"] == "RATE_LIMITED" and 1 <= body["retryAfterSeconds"] <= 60
    assert headers["retry-after"] == str(body["retryAfterSeconds"])
    assert headers["cache-control"] == "no-store"
    assert _public(api, "/public/account", _link(api, other_id)["token"])[0] == 200


def test_los_ajustes_los_cambia_el_dueno_y_surten_efecto_al_instante(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000)
    token = _link(api, customer_id)["token"]

    assert api.get("/api/settings", EMPLOYEE)[0] == 403
    assert api.call("PUT", "/api/settings", EMPLOYEE, {"publicAccountEnabled": False})[0] == 403
    status, body = api.get("/api/settings", OWNER)
    assert status == 200 and body["settings"] == {
        "storeName": "Mi negocio",
        "timezone": "America/Mexico_City",
        "publicAccountEnabled": True,
        "minPartialCents": 1_000,
        "linkIdleDays": 180,
        "paydayHour": 10,
        "paydayRetryHour": 18,
        "paydayPushValiditySeconds": 600,
        "paymentLinkEnabled": False,
        "creditLimitsEnabled": True,
    }

    # El link de pago nace apagado: lo enciende el dueño y la app se entera.
    assert api.call("PUT", "/api/settings", OWNER, {"paymentLinkEnabled": "sí"})[0] == 400
    status, body = api.call("PUT", "/api/settings", OWNER, {"paymentLinkEnabled": True})
    assert status == 200 and body["settings"]["paymentLinkEnabled"] is True
    assert api.get("/api/me")[1]["store"]["paymentLinkEnabled"] is True
    api.call("PUT", "/api/settings", OWNER, {"paymentLinkEnabled": False})

    status, body = api.call(
        "PUT", "/api/settings", OWNER, {"publicAccountEnabled": False, "minPartialCents": 2_500}
    )
    assert status == 200 and body["settings"]["publicAccountEnabled"] is False

    # Mi cuenta apagada: ningún enlace abre, y la tienda lo sabe al compartir.
    assert _public(api, "/public/account", token)[:2] == (404, INVALID)
    assert _link(api, customer_id)["publicAccountEnabled"] is False
    # El abono mínimo nuevo ya rige para cobrar y se anuncia a la app.
    assert api.get("/api/me")[1]["store"]["minPartialCents"] == 2_500
    status, body = api.post(
        "/api/charges", {"customerId": customer_id, "amountCents": 2_000, "channel": "QR"}
    )
    assert (status, body["code"]) == (400, "AMOUNT_BELOW_MINIMUM")
    assert api.call("PUT", "/api/settings", OWNER, {"minPartialCents": 5})[0] == 400

    api.call("PUT", "/api/settings", OWNER, {"publicAccountEnabled": True})
    assert _public(api, "/public/account", token)[0] == 200
    assert api.get("/api/settings", OWNER)[1]["settings"]["minPartialCents"] == 2_500


def test_el_enlace_de_un_cliente_que_no_existe_es_404(api: Api) -> None:  # noqa: F811
    assert api.get("/api/customers/noexiste/link")[1]["code"] == "CUSTOMER_NOT_FOUND"
    assert api.post("/api/customers/noexiste/link/rotate")[1]["code"] == "CUSTOMER_NOT_FOUND"
    status, body = api.call("PUT", "/api/customers/noexiste/link", OWNER, {"enabled": True})
    assert (status, body["code"]) == (404, "CUSTOMER_NOT_FOUND")
