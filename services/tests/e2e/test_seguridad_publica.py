"""Seguridad de las rutas públicas, recorriendo todas las que declara `routes.json`.

Una ruta pública nueva entra sola a estas pruebas: todo enlace que no sirve
responde lo mismo en cada una, ninguna respuesta se guarda en caché y ningún
registro lleva el token, el celular ni el nombre.
"""

import json
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from fiado.entrypoints import bootstrap
from tests.e2e.test_fiado_api import EMPLOYEE, OWNER, Api, api, emit, simulator  # noqa: F401
from tests.e2e.test_mi_cuenta_api import INVALID, _link, _pay_part
from tests.fakes import tampered

pytestmark = pytest.mark.integration
ROUTES = json.loads((Path(__file__).parents[2] / "local" / "routes.json").read_text())
PUBLIC_ROUTES = sorted(route for route in ROUTES if route.split(" ")[1].startswith("/public/"))
# La comprobación de un comprobante usa el token del comprobante, no el de la cuenta.
ACCOUNT_ROUTES = [route for route in PUBLIC_ROUTES if route != "GET /public/receipt"]
DAY = 24 * 60 * 60


def _request(api: Api, route: str, token: str | None, resource: str = "0000000000aaaaaaaaaaaa"):  # noqa: F811
    method, path = route.split(" ")
    request = urllib.request.Request(
        f"{api.base}{path.replace('{id}', resource)}",
        method=method,
        data=None if method == "GET" else b"{}",
        headers={
            **({"authorization": f"Bearer {token}"} if token else {}),
            **({} if method == "GET" else {"content-type": "application/json"}),
        },
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read()), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read()), dict(error.headers)


def test_las_rutas_publicas_no_piden_sesion_y_son_las_que_se_esperan() -> None:
    assert all(ROUTES[route] == {"handler": "fiado.entrypoints.public.handler", "auth": False}
               for route in PUBLIC_ROUTES)  # fmt: skip
    assert len(ACCOUNT_ROUTES) == len(PUBLIC_ROUTES) - 1 >= 7


@pytest.mark.parametrize("route", ACCOUNT_ROUTES)
def test_un_enlace_que_no_sirve_responde_lo_mismo_en_cada_ruta(
    api: Api,  # noqa: F811
    route: str,
    monkeypatch,
    tmp_path,
) -> None:
    monkeypatch.setenv(bootstrap.SIMULATED_CLOCK_VARIABLE, str(tmp_path / "reloj.json"))
    bootstrap.reset()
    rotated_id, _ = api.customer_with_debts(8_000)
    disabled_id, _ = api.customer_with_debts(5_000)
    idle_id, _ = api.customer_with_debts(3_000)
    rotated = _link(api, rotated_id)["token"]
    disabled = _link(api, disabled_id)["token"]
    idle = _link(api, idle_id)["token"]
    assert api.post(f"/api/customers/{rotated_id}/link/rotate")[0] == 200
    assert (
        api.call("PUT", f"/api/customers/{disabled_id}/link", OWNER, {"enabled": False})[0] == 200
    )

    answers = {
        "sin token": _request(api, route, None),
        "inventado": _request(api, route, "no-es-un-token"),
        "firma alterada": _request(api, route, tampered(idle)),
        "anulado": _request(api, route, rotated),
        "desactivado": _request(api, route, disabled),
    }
    # Caducado: 181 días sin abrirlo ni compartirlo.
    bootstrap.simulated_clock().set_to(bootstrap.now() + 181 * DAY)
    answers["caducado"] = _request(api, route, idle)
    bootstrap.simulated_clock().reset()
    # Mi cuenta apagada para todo el negocio.
    fresh = _link(api, idle_id)["token"]
    assert api.call("PUT", "/api/settings", OWNER, {"publicAccountEnabled": False})[0] == 200
    answers["negocio apagado"] = _request(api, route, fresh)

    for case, (status, body, headers) in answers.items():
        assert (status, body) == (404, INVALID), case
        assert headers["cache-control"] == "no-store", case
        assert headers["referrer-policy"] == "no-referrer", case


def test_ninguna_respuesta_publica_se_guarda_ni_deja_datos_en_los_registros(
    api: Api,  # noqa: F811
    emit,  # noqa: F811
    capfd,
) -> None:
    customer_id, _ = api.customer_with_debts(8_000, 12_000)
    other_id, _ = api.customer_with_debts(5_000)
    receipt = _pay_part(api, emit, customer_id, 5_000)
    theirs = _pay_part(api, emit, other_id, 5_000)
    token = _link(api, customer_id)["token"]
    capfd.readouterr()  # lo anterior son rutas del negocio

    seen: list[tuple[str, int]] = []
    for route in ACCOUNT_ROUTES:
        # Con un recurso propio, con uno ajeno y con uno que no existe.
        for resource in (receipt["id"], theirs["id"], "0000000000aaaaaaaaaaaa"):
            status, _, headers = _request(api, route, token, resource)
            seen.append((route, status))
            assert headers["cache-control"] == "no-store", route
            assert status < 500, route
            if "{id}" not in route:
                break
    for share_token in (receipt["shareToken"], tampered(receipt["shareToken"])):
        status, _, headers = _request(api, "GET /public/receipt", share_token)
        seen.append(("GET /public/receipt", status))
        assert headers["cache-control"] == "no-store"

    # Hubo de todo: lecturas correctas, rechazos y recursos ajenos.
    statuses = {status for _, status in seen}
    assert {200, 400, 404} <= statuses
    assert ("GET /public/receipts/{id}", 200) in seen and ("GET /public/receipt", 200) in seen
    logged = "".join(capfd.readouterr())
    assert "public_account_read" in logged and "public_rejected" in logged
    for secret in (token, receipt["shareToken"], "5555550101", "Lupita", "Ficticia"):
        assert secret not in logged


def test_los_limites_cortan_tambien_al_cambiar_el_dia_de_pago(api: Api) -> None:  # noqa: F811
    customer_id, _ = api.customer_with_debts(8_000)
    token = _link(api, customer_id)["token"]

    def put() -> tuple[int, dict, dict]:
        request = urllib.request.Request(
            f"{api.base}/public/payday",
            method="PUT",
            data=json.dumps({"frequency": "BIWEEKLY"}).encode(),
            headers={"authorization": f"Bearer {token}", "content-type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.loads(response.read()), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read()), dict(error.headers)

    answers = [put() for _ in range(22)]

    cut = [answer for answer in answers if answer[0] == 429]
    # 10 cambios cada 10 minutos; si la ventana cambia a media prueba pasan 20 como mucho.
    assert answers[0][0] == 200 and len(cut) >= 2
    status, body, headers = cut[0]
    assert body["code"] == "RATE_LIMITED" and int(headers["retry-after"]) >= 1
    assert headers["cache-control"] == "no-store"
