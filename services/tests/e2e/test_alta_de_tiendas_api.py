"""Alta de tiendas de punta a punta en local: registro, cuenta en pey y aislamiento.

Con el interruptor apagado nada cambia. Encendido, una cuenta sin grupo da de
alta su tienda con una CLABE (que no se guarda), fía mientras su cuenta se
activa, cobra a su propia cuenta cuando ya está activa, y nunca lee ni escribe
datos de otro negocio.
"""

import json
from pathlib import Path

import pytest

from fiado.domain.clabe import control_digit
from fiado.domain.stores import CodiStatus
from fiado_local.emit import build_deliveries, send
from tests.e2e.test_fiado_api import (  # noqa: F401
    EMPLOYEE,
    OWNER,
    Api,
    _items,
    _reference,
    api,
    simulator,
)
from tests.fakes import FAKE_WEBHOOK_SECRET

pytestmark = pytest.mark.integration

NUEVA, OTRA = "dev-nueva-girasol", "dev-nueva-jacaranda"


def _clabe(first_seventeen: str = "64618000000000001") -> str:
    """Una CLABE ficticia con su dígito de control bien calculado."""
    return f"{first_seventeen}{control_digit(first_seventeen)}"


CLABE = _clabe()
HOLDER = "Titular Ficticia Del Girasol"


@pytest.fixture
def self_service(local_env, monkeypatch):
    monkeypatch.setenv("SELF_SERVICE_STORES", "1")
    return local_env


def _register(api: Api, token: str = NUEVA, **changes):  # noqa: F811
    body = {
        "storeName": "Tienda El Girasol",
        "holder": HOLDER,
        "clabe": CLABE,
        "entity": "PERSON",
    } | changes
    return api.post("/api/stores", body, token)


def _activate(simulator, status: CodiStatus = CodiStatus.ACTIVE) -> dict:  # noqa: F811
    from fiado.entrypoints import bank_accounts

    for account_id in simulator.bank_account_ids():
        simulator.set_bank_account_status(account_id, status)
    return bank_accounts.handler({}, None)


def _customer(api: Api, token: str, name: str, phone: str, *amounts: int):  # noqa: F811
    status, body = api.post(
        "/api/customers", {"name": name, "phone": phone, "consent": True}, token
    )
    assert status == 201, body
    customer_id = body["customer"]["id"]
    debts = []
    for amount in amounts:
        status, body = api.post(
            "/api/debts",
            {"customerId": customer_id, "concept": "Abarrotes", "amountCents": amount},
            token,
        )
        assert status == 201, body
        debts.append(body["debt"]["id"])
    return customer_id, debts


# --- Apagado por omisión ---------------------------------------------------------------


def test_apagado_no_existe_el_alta_ni_entra_una_cuenta_sin_grupo(api: Api) -> None:  # noqa: F811
    assert _register(api, OWNER)[0] == 404
    # Una cuenta sin grupo no es nadie para la instalación.
    assert api.get("/api/me", NUEVA)[0] == 401
    store = api.get("/api/me", OWNER)[1]["store"]
    assert store["id"] == "tienda-demo" and store["bankAccount"] is None


# --- Registro -------------------------------------------------------------------------


def test_registro_valida_la_clabe_y_no_la_guarda(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    dynamodb_table,
    capfd,
) -> None:
    status, body = api.get("/api/me", NUEVA)
    assert status == 403 and body["code"] == "NO_STORE"
    assert api.get("/api/customers", NUEVA)[0] == 403

    wrong_digit = CLABE[:17] + str((int(CLABE[17]) + 1) % 10)
    for clabe, code in ((wrong_digit, "INVALID_CLABE"), (CLABE[:17], "INVALID_CLABE")):
        status, body = _register(api, clabe=clabe)
        assert status == 400 and body["code"] == code, body
    assert _register(api, storeName="  ")[1]["code"] == "INVALID_STORE_NAME"
    assert _register(api, holder="")[1]["code"] == "INVALID_HOLDER"
    assert _register(api, entity="GOBIERNO")[1]["code"] == "INVALID_ENTITY"
    assert _items(dynamodb_table, "META") == []

    status, body = _register(api, clabe=f"{CLABE[:6]} {CLABE[6:]}")  # con espacio, como se dicta
    assert status == 201, body
    account = body["store"]["bankAccount"]
    assert account["clabeLast4"] == CLABE[-4:] and account["status"] == "PENDING"
    assert account["canCollect"] is False
    assert account["notice"] == "Banxico la activa en hasta 5 días hábiles."

    me = api.get("/api/me", NUEVA)[1]
    assert me["user"]["role"] == "owner"
    assert me["store"]["id"] == body["store"]["id"] != "tienda-demo"
    assert me["store"]["name"] == "Tienda El Girasol"
    # El link de pago de pey no acepta cuenta destino: una tienda dada de alta no lo ofrece.
    assert me["store"]["paymentLinkEnabled"] is False

    # Una cuenta, una tienda. Y quien ya es del negocio de la instalación no registra otra.
    assert _register(api)[0] == 409
    assert _register(api, OWNER)[1]["code"] == "STORE_ALREADY_REGISTERED"

    # Ni la CLABE ni el titular quedan en la tabla ni en los registros: solo los últimos 4.
    client, table = dynamodb_table
    stored = json.dumps(client.scan(TableName=table, ConsistentRead=True)["Items"])
    logged = "".join(capfd.readouterr())
    for secret in (CLABE, CLABE[:14], HOLDER):
        assert secret not in stored and secret not in logged
    [meta] = _items(dynamodb_table, "META")
    assert set(meta) == {
        "PK",
        "SK",
        "entity",
        "name",
        "ownerId",
        "createdAt",
        "bankAccountId",
        "clabeLast4",
        "codiStatus",
        "bankRegisteredAt",
        "bankCheckedAt",
    }


@pytest.mark.parametrize(
    ("fault", "code", "says"),
    [
        ("bank-forbidden", "BANK_ACCOUNT_FORBIDDEN", "no tiene permiso en pey"),
        ("rate-limited", "BANK_ACCOUNT_UNAVAILABLE", "inténtalo de nuevo"),
    ],
)
def test_si_pey_no_registra_la_cuenta_se_dice_claro_y_no_queda_nada(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    dynamodb_table,
    fault: str,
    code: str,
    says: str,
) -> None:
    simulator.arm(fault)

    status, body = _register(api)

    assert status == 502 and body["code"] == code and says in body["message"]
    assert "FORBIDDEN" not in body["message"] and "403" not in body["message"]
    assert _items(dynamodb_table, "META") == [] and api.get("/api/me", NUEVA)[0] == 403
    # Se puede volver a intentar.
    assert _register(api)[0] == 201


# --- Fía, pero no cobra hasta que la cuenta está activa ----------------------------------


def test_sin_cuenta_activa_fia_pero_no_cobra_y_el_programador_la_activa(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    dynamodb_table,
) -> None:
    from fiado.entrypoints import bank_accounts, payday

    store_id = _register(api)[1]["store"]["id"]
    customer_id, debts = _customer(api, NUEVA, "Chela Robles", "5500000101", 8_000)

    status, body = api.post("/api/charges", {"debtIds": debts, "channel": "QR"}, NUEVA)
    assert status == 409 and body["code"] == "BANK_ACCOUNT_NOT_ACTIVE"
    assert "Banxico la activa en hasta 5 días hábiles" in body["message"]
    assert _items(dynamodb_table, "CHARGE#") == []

    # El programador pregunta a pey: sigue en trámite, y luego ya está activa.
    assert bank_accounts.handler({}, None) == {
        "enabled": True,
        "checked": 1,
        "activated": 0,
        "failed": 0,
        "unreachable": 0,
    }
    assert payday.handler({}, None)["expired_charges"] == 0  # corre para los dos negocios
    assert _activate(simulator)["activated"] == 1
    account = api.get("/api/me", NUEVA)[1]["store"]["bankAccount"]
    assert account["status"] == "ACTIVE" and account["canCollect"] and account["notice"] is None
    assert account["activatedAt"] is not None
    # Ya activa, el programador no vuelve a preguntar por ella.
    assert bank_accounts.handler({}, None)["checked"] == 0

    # Cobra a su propia cuenta, y el aviso de pey salda su nota por la metadata.
    status, body = api.post("/api/charges", {"debtIds": debts, "channel": "QR"}, NUEVA)
    assert status == 201, body
    charge = body["charge"]
    reference = _reference(dynamodb_table, charge["id"])
    state = json.loads(Path(self_service["PEY_SIMULATOR_STATE"]).read_text())
    [bank_account_id] = state["bankAccounts"]
    assert state["charges"][reference]["bankAccountId"] == bank_account_id
    assert state["charges"][reference]["metadata"]["storeId"] == store_id
    # El link de pago no: caería en la cuenta de la instalación.
    assert api.post("/api/charges", {"debtIds": debts, "channel": "LINK"}, NUEVA)[0] != 201

    [delivery] = build_deliveries(
        "normal",
        simulator=simulator,
        secret=FAKE_WEBHOOK_SECRET,
        store_id=store_id,
        reference=reference,
        event="qr",
        amount_cents=8_000,
    )
    assert json.loads(send(delivery, f"{api.base}/webhooks/pey").body)["status"] == "RECORDED"
    [mine] = api.get("/api/customers", NUEVA)[1]["customers"]
    assert mine["id"] == customer_id and mine["balanceCents"] == 0
    # El pago quedó en su negocio; el de la instalación no vio nada.
    payments = _items(dynamodb_table, "PAY#")
    assert [p["PK"]["S"] for p in payments] == [f"STORE#{store_id}"]
    assert api.get("/api/exceptions", OWNER)[1]["open"] == []


def test_una_cuenta_que_pey_ya_no_reconoce_queda_con_error(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
) -> None:
    from fiado.entrypoints import bank_accounts

    _register(api)
    _, debts = _customer(api, NUEVA, "Beto Saldana", "5500000102", 5_000)
    simulator.arm("bank-forbidden")
    assert bank_accounts.handler({}, None)["unreachable"] == 1  # un 403 se reintenta
    simulator.arm("bank-not-found")
    assert bank_accounts.handler({}, None)["failed"] == 1  # un 404 es definitivo

    account = api.get("/api/me", NUEVA)[1]["store"]["bankAccount"]
    assert account["status"] == "ERROR" and account["canCollect"] is False
    status, body = api.post("/api/charges", {"debtIds": debts, "channel": "QR"}, NUEVA)
    assert status == 409 and body["code"] == "BANK_ACCOUNT_ERROR"


# --- Aislamiento por negocio -----------------------------------------------------------


def test_una_duena_no_lee_ni_escribe_datos_de_otro_negocio(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    dynamodb_table,
) -> None:
    main_customer, main_debts = _customer(api, OWNER, "Memo Arellano", "5500000104", 9_000)
    main_charge = api.charge(main_debts)
    girasol = _register(api, NUEVA)[1]["store"]["id"]
    jacaranda = _register(
        api, OTRA, storeName="Tienda La Jacaranda", clabe=_clabe("64618000000000002")
    )[1]["store"]["id"]
    assert len({girasol, jacaranda, "tienda-demo"}) == 3
    _activate(simulator)
    mine, my_debts = _customer(api, NUEVA, "Chela Robles", "5500000101", 4_000)
    theirs, their_debts = _customer(api, OTRA, "Paty Ochoa", "5500000105", 6_000)

    # Cada quien ve solo lo suyo.
    assert [c["id"] for c in api.get("/api/customers", NUEVA)[1]["customers"]] == [mine]
    assert [c["id"] for c in api.get("/api/customers", OTRA)[1]["customers"]] == [theirs]
    assert [c["id"] for c in api.get("/api/customers", OWNER)[1]["customers"]] == [main_customer]
    assert api.get("/api/dashboard", NUEVA)[1]["totalCents"] == 4_000

    # Leer lo ajeno: no existe, sea del negocio de la instalación o de otra tienda.
    for foreign_customer in (main_customer, theirs):
        for path in ("debts", "receipts", "link"):
            status, _ = api.get(f"/api/customers/{foreign_customer}/{path}", NUEVA)
            assert status == 404, (path, status)
    assert api.get(f"/api/charges/{main_charge['id']}", NUEVA)[0] == 404

    # Escribir en lo ajeno: tampoco.
    for foreign_customer, foreign_debts in ((main_customer, main_debts), (theirs, their_debts)):
        status, _ = api.post(
            "/api/debts",
            {"customerId": foreign_customer, "concept": "Pan", "amountCents": 100},
            NUEVA,
        )
        assert status == 404
        status, _ = api.call(
            "PUT",
            f"/api/customers/{foreign_customer}/credit-limit",
            NUEVA,
            {"creditLimitCents": 100},
        )
        assert status == 404
        assert api.post(f"/api/debts/{foreign_debts[0]}/cancel", {}, NUEVA)[0] == 404
        assert api.post("/api/charges", {"debtIds": foreign_debts, "channel": "QR"}, NUEVA)[0] in (
            400,
            404,
        )
    assert api.post(f"/api/charges/{main_charge['id']}/cancel", {}, NUEVA)[0] == 404
    # Mandar otro negocio en el cuerpo o en una cabecera no cambia de quién es la petición.
    status, body = api.call(
        "POST",
        "/api/customers",
        NUEVA,
        {"name": "Tona Villarreal", "phone": "5500000103", "consent": True, "storeId": jacaranda},
        {"x-store-id": jacaranda},
    )
    assert status == 201
    assert len(api.get("/api/customers", OTRA)[1]["customers"]) == 1

    # Nada cambió del otro lado.
    assert api.balance(main_customer) == 9_000
    assert api.get("/api/customers", OTRA)[1]["customers"][0]["balanceCents"] == 6_000
    assert api.get(f"/api/charges/{main_charge['id']}", OWNER)[1]["charge"]["status"] == "PENDING"

    # Los enlaces públicos tampoco cruzan: el de una tienda no abre con el negocio de otra.
    link = api.get(f"/api/customers/{mine}/link", NUEVA)[1]["link"]["token"]
    assert link.startswith(f"{girasol}~")
    assert api.call("GET", "/public/account", link)[0] == 200
    forged = f"{jacaranda}~{link.split('~', 1)[1]}"
    assert api.call("GET", "/public/account", forged)[0] != 200
    assert api.call("GET", "/public/account", link.split("~", 1)[1])[0] != 200
    main_link = api.get(f"/api/customers/{main_customer}/link", OWNER)[1]["link"]["token"]
    assert "~" not in main_link and api.call("GET", "/public/account", main_link)[0] == 200
    assert api.call("GET", "/public/account", f"{girasol}~{main_link}")[0] != 200

    # En la tabla, cada renglón de datos está en la partición de su negocio.
    customers = _items(dynamodb_table, "CUST#")
    assert sorted(c["PK"]["S"] for c in customers) == sorted(
        [f"STORE#{girasol}"] * 2 + [f"STORE#{jacaranda}", "STORE#tienda-demo"]
    )


def test_un_aviso_con_un_negocio_que_no_existe_queda_por_revisar(
    self_service,  # antes que la API: el servidor lee sus rutas al arrancar
    api: Api,  # noqa: F811
    simulator,  # noqa: F811
    dynamodb_table,
) -> None:
    _, debts = _customer(api, OWNER, "Lalo Quiroz", "5500000106", 7_000)
    charge = api.charge(debts)
    reference = _reference(dynamodb_table, charge["id"])
    state_path = Path(self_service["PEY_SIMULATOR_STATE"])
    state = json.loads(state_path.read_text())
    state["charges"][reference]["metadata"]["storeId"] = "t0123456789abcdef"
    state_path.write_text(json.dumps(state))

    [delivery] = build_deliveries(
        "normal",
        simulator=simulator,
        secret=FAKE_WEBHOOK_SECRET,
        store_id="tienda-demo",
        reference=reference,
        event="qr",
        amount_cents=7_000,
    )
    send(delivery, f"{api.base}/webhooks/pey")

    tray = api.get("/api/exceptions", OWNER)[1]["open"]
    assert len(tray) == 1
    assert api.debt_statuses(_items(dynamodb_table, "CUST#")[0]["customerId"]["S"], debts) == [
        "OPEN"
    ]
