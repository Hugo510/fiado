"""La Lambda de API sin red ni base: quién llama, qué rol tiene y cómo salen los errores."""

import json
from typing import Any

import pytest

from fiado.application.customers import Customers
from fiado.application.ports import PaymentGatewayError
from fiado.entrypoints import api, bootstrap
from tests.fakes import FAKE_NOW, InMemoryLedger


def _event(method: str, path: str, *, groups: str | None = "[owner]", body: Any = None) -> dict:
    claims = {"sub": "usuario-ficticio", "email": "duena@fiado.example"}
    if groups is not None:
        claims["cognito:groups"] = groups
    return {
        "version": "2.0",
        "routeKey": f"{method} {path}",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"content-type": "application/json"},
        "requestContext": {
            "http": {"method": method, "path": path, "sourceIp": "127.0.0.1"},
            "authorizer": {"jwt": {"claims": claims, "scopes": None}},
            "requestId": "peticion-ficticia",
            "stage": "$default",
        },
        "body": body if isinstance(body, str) or body is None else json.dumps(body),
        "isBase64Encoded": False,
    }


def _call(event: dict) -> tuple[int, dict]:
    response = api.handler(event, object())
    return response["statusCode"], json.loads(response["body"])


@pytest.fixture(autouse=True)
def in_memory(monkeypatch: pytest.MonkeyPatch) -> InMemoryLedger:
    ledger = InMemoryLedger()
    ids = iter(f"id-{n}" for n in range(100))
    customers = Customers(ledger=ledger, clock=lambda: FAKE_NOW, new_id=lambda: next(ids))
    monkeypatch.setenv("STORE_ID", "tienda-demo")
    monkeypatch.setattr(bootstrap, "customers", lambda: customers)
    monkeypatch.setattr(bootstrap, "ledger", lambda: ledger)
    return ledger


@pytest.mark.parametrize(
    ("groups", "role"),
    [("[owner]", "owner"), ("[employee]", "employee"), ("[employee owner]", "owner")],
)
def test_el_rol_sale_de_los_grupos_del_token(groups: str, role: str) -> None:
    status, body = _call(_event("GET", "/api/me", groups=groups))

    assert (status, body["user"]["role"]) == (200, role)


@pytest.mark.parametrize("groups", [None, "[]", "[otro-grupo]"])
def test_un_usuario_sin_grupo_del_negocio_no_entra(groups: str | None) -> None:
    status, body = _call(_event("GET", "/api/customers", groups=groups))

    assert (status, body["code"]) == (403, "NO_ROLE")


@pytest.mark.parametrize("body", ["{no es json", "[1, 2]", None])
def test_cuerpo_que_no_es_un_objeto_json(body: Any) -> None:
    status, payload = _call(_event("POST", "/api/customers", body=body))

    assert (status, payload["code"]) == (400, "INVALID_BODY")


def test_alta_de_cliente_y_filtro_por_rol_en_la_respuesta() -> None:
    new = {"name": "Lupita Ficticia", "phone": "5555550101", "consent": True}
    status, created = _call(_event("POST", "/api/customers", groups="[employee]", body=new))

    assert status == 201
    assert set(created["customer"]) == {"id", "name", "phoneMasked", "owes"}
    _, as_owner = _call(_event("GET", "/api/customers"))
    assert as_owner["customers"][0]["balanceCents"] == 0


def test_ruta_inexistente_y_fallo_de_pey_no_filtran_detalles(monkeypatch) -> None:
    assert _call(_event("GET", "/api/no-existe")) == (
        404,
        {"code": "NOT_FOUND", "message": "La ruta no existe."},
    )

    class Broken:
        def create(self, *args: Any, **kwargs: Any):
            raise PaymentGatewayError("detalle interno de pey con request id")

    monkeypatch.setattr(bootstrap, "charges", lambda: Broken())
    status, body = _call(_event("POST", "/api/charges", body={"debtIds": ["d"], "channel": "QR"}))

    assert (status, body["code"]) == (502, "PAYMENTS_UNAVAILABLE")
    assert "detalle interno" not in json.dumps(body)


def test_eventos_sin_cursor_no_devuelven_historia() -> None:
    status, body = _call(_event("GET", "/api/events"))

    assert status == 200 and body["events"] == [] and body["cursor"].endswith("Z")
