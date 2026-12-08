"""Los candados de la tienda de demostración, sin base de datos.

`source = DEMO` no puede existir fuera del despliegue de demostración: aquí se
prueba que el paquete no carga sin `DEMO_MODE`, que nada lo importa al
arrancar, que el caso de uso y la bandeja rechazan el origen, y que un aviso
de pey nunca produce un pago de demostración.
"""

import ast
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from fiado.application.ports import DemoSourceNotAllowed, PaymentSource, StoredPayment
from fiado.demo_mode import (
    DEMO_STORE_ID,
    DemoStoreMismatch,
    InvalidDemoMode,
    demo_mode_enabled,
    require_demo_store,
)
from fiado.domain.customers import Customer
from fiado.domain.errors import TooManyRequests
from fiado.domain.payments import Channel, PaymentNotification, payments_from_webhook_event
from tests.fakes import InMemoryPaymentInbox

SRC = Path(__file__).resolve().parents[1] / "src"
DEMO_MODULES = sorted(
    "fiado.demo" + ("" if path.stem == "__init__" else f".{path.stem}")
    for path in (SRC / "fiado" / "demo").glob("*.py")
)


def _import(module: str, **env: str) -> subprocess.CompletedProcess[str]:
    clean = {k: v for k, v in os.environ.items() if k not in ("DEMO_MODE", "STORE_ID")}
    return subprocess.run(
        [sys.executable, "-c", f"import {module}"],
        env={**clean, "PYTHONPATH": str(SRC), **env},
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture
def demo_package(monkeypatch: pytest.MonkeyPatch) -> None:
    """Deja importar `fiado.demo` en este proceso, como en el despliegue de demostración."""
    monkeypatch.setenv("DEMO_MODE", "1")


# --- DEMO_MODE -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("1", True), ("true", True), (" TRUE ", True), ("", False), ("0", False), ("false", False)],
)
def test_demo_mode_solo_tiene_encendido_y_apagado(raw: str, expected: bool) -> None:
    assert demo_mode_enabled({"DEMO_MODE": raw}) is expected
    assert demo_mode_enabled({}) is False


@pytest.mark.parametrize("raw", ["si", "yes", "on", "2", "demo"])
def test_un_valor_a_medias_no_enciende_ni_apaga_en_silencio(raw: str) -> None:
    with pytest.raises(InvalidDemoMode):
        demo_mode_enabled({"DEMO_MODE": raw})


def test_con_demo_mode_solo_vale_el_negocio_de_demostracion() -> None:
    require_demo_store(DEMO_STORE_ID)
    for other in ("tienda-demo", "", DEMO_STORE_ID + "-2"):
        with pytest.raises(DemoStoreMismatch):
            require_demo_store(other)


# --- El paquete se niega a cargar ------------------------------------------------------


def test_el_paquete_de_demostracion_tiene_los_modulos_esperados() -> None:
    assert DEMO_MODULES == [
        "fiado.demo",
        "fiado.demo.accounts",
        "fiado.demo.gateway",
        "fiado.demo.limits",
        "fiado.demo.payments",
        "fiado.demo.reset",
        "fiado.demo.routes",
        "fiado.demo.seed",
    ]


@pytest.mark.parametrize("module", DEMO_MODULES)
def test_sin_demo_mode_ningun_modulo_de_demostracion_carga(module: str) -> None:
    for env in ({}, {"DEMO_MODE": "0"}, {"DEMO_MODE": ""}):
        result = _import(module, **env)
        assert result.returncode != 0, module
        assert "DemoModeDisabled" in result.stderr


def test_con_demo_mode_el_paquete_carga() -> None:
    result = _import("fiado.demo.payments, fiado.demo.limits, fiado.demo.reset", DEMO_MODE="1")
    assert result.returncode == 0, result.stderr


def test_las_lambdas_normales_arrancan_sin_tocar_el_paquete_de_demostracion() -> None:
    code = (
        "import sys;"
        "import fiado.entrypoints.api, fiado.entrypoints.public, fiado.entrypoints.webhook,"
        " fiado.entrypoints.payday;"
        "print([m for m in sys.modules if m.startswith('fiado.demo.') or m == 'fiado.demo'])"
    )
    clean = {k: v for k, v in os.environ.items() if k != "DEMO_MODE"}
    result = subprocess.run(
        [sys.executable, "-c", code],
        env={**clean, "PYTHONPATH": str(SRC), "STORE_ID": "tienda-ficticia"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().splitlines()[-1] == "[]"


def test_la_lambda_de_restablecer_se_niega_sin_demo_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    from fiado.demo_mode import DemoModeDisabled
    from fiado.entrypoints import bootstrap, demo_reset

    monkeypatch.delenv("DEMO_MODE", raising=False)
    monkeypatch.setenv("STORE_ID", DEMO_STORE_ID)
    bootstrap.reset()
    with pytest.raises(DemoModeDisabled):
        demo_reset.handler({}, None)
    bootstrap.reset()


def test_nada_fuera_del_paquete_lo_importa_al_cargar() -> None:
    """Solo se importa dentro de una función o tras preguntar por `DEMO_MODE`."""
    offenders: list[str] = []
    for path in (SRC / "fiado").rglob("*.py"):
        if "demo" in path.relative_to(SRC / "fiado").parts[:1]:
            continue
        for node in ast.parse(path.read_text(encoding="utf-8")).body:
            names: list[str] = []
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            if any(name == "fiado.demo" or name.startswith("fiado.demo.") for name in names):
                offenders.append(str(path.relative_to(SRC)))
    assert offenders == []


def test_las_capas_internas_no_conocen_la_demostracion() -> None:
    offenders: list[str] = []
    for layer in ("domain", "application", "infrastructure"):
        for path in (SRC / "fiado" / layer).rglob("*.py"):
            text = path.read_text(encoding="utf-8")
            if "fiado.demo." in text or "from fiado.demo " in text or "import fiado.demo\n" in text:
                offenders.append(str(path.relative_to(SRC)))
    assert offenders == []


# --- source = DEMO ----------------------------------------------------------------------


def _demo_payment() -> PaymentNotification:
    return PaymentNotification(
        transaction_id="DEMO-ficticio",
        channel=Channel.QR,
        amount_cents=1_000,
        pey_reference="ref-ficticia",
        api_key_id=None,
        date_paid=1_800_000_000,
        store_id="tienda-ficticia",
        charge_id=None,
        demo=True,
    )


def test_la_bandeja_rechaza_el_origen_demo_si_no_es_la_demostracion() -> None:
    inbox = InMemoryPaymentInbox()
    stored = [StoredPayment(store_id="tienda-ficticia", payment=_demo_payment())]
    with pytest.raises(DemoSourceNotAllowed):
        inbox.record(
            delivery=None,
            payments=stored,
            source=PaymentSource.DEMO,
            received_at=1,
            store_id="tienda-ficticia",
        )
    assert inbox.payments == {}


def test_el_caso_de_uso_rechaza_pagos_de_demostracion_fuera_de_ella(world) -> None:
    for source in PaymentSource:
        with pytest.raises(DemoSourceNotAllowed):
            world.recorder.execute([_demo_payment()], source=source)
    assert world.inbox.payments == {}


def test_un_aviso_de_pey_nunca_produce_un_pago_de_demostracion() -> None:
    fixtures = Path(__file__).parent / "fixtures"
    for name in ("codi_qr_payment_received", "codi_pn_payment_received"):
        event = json.loads((fixtures / f"{name}.json").read_text(encoding="utf-8"))
        # Aunque el aviso intente marcarse, el campo no se lee de fuera.
        event |= {"demo": True, "source": "DEMO"}
        if isinstance(event.get("metadata"), dict):
            event["metadata"] = event["metadata"] | {"demo": "true"}
        payments = payments_from_webhook_event(event)
        assert payments and all(payment.demo is False for payment in payments)


# --- Lista de celulares y tope ------------------------------------------------------------


class _Hits:
    def __init__(self) -> None:
        self.count = 0

    def count_hit(self, subject: str, action: str, *, window_start: int, expires_at: int) -> int:
        self.count += 1
        return self.count


def _customer(phone: str) -> Customer:
    return Customer(id="c1", name="Lupita Ficticia", phone=phone, consent_at=1, created_at=1)


def test_la_lista_de_celulares_vacia_rechaza_toda_solicitud(demo_package: None) -> None:
    from fiado.demo.limits import DemoChargeGuard, DemoPushNotAllowed, parse_push_allowlist

    hits = _Hits()
    guard = DemoChargeGuard(
        ledger=hits,  # type: ignore[arg-type]
        clock=lambda: 1_800_000_000,
        push_allowlist=parse_push_allowlist(None),
    )
    with pytest.raises(DemoPushNotAllowed) as error:
        guard(Channel.PUSH, _customer("5555550101"))
    assert "solo sale a celulares autorizados" in str(error.value)
    assert hits.count == 0  # el rechazo no gasta el tope del día
    guard(Channel.QR, _customer("5555550101"))
    assert hits.count == 1


def test_la_lista_deja_pasar_solo_a_sus_celulares(demo_package: None) -> None:
    from fiado.demo.limits import DemoChargeGuard, DemoPushNotAllowed, parse_push_allowlist

    guard = DemoChargeGuard(
        ledger=_Hits(),  # type: ignore[arg-type]
        clock=lambda: 1_800_000_000,
        push_allowlist=parse_push_allowlist("5555550101, 5555550102"),
    )
    guard(Channel.PUSH, _customer("5555550102"))
    with pytest.raises(DemoPushNotAllowed):
        guard(Channel.PUSH, _customer("5555550103"))


@pytest.mark.parametrize("raw", ["555555010", "55555501011", "cinco", "5555550101;5555550102"])
def test_una_lista_mal_escrita_es_un_error_de_configuracion(demo_package: None, raw: str) -> None:
    from fiado.demo.limits import parse_push_allowlist

    with pytest.raises(ValueError, match="DEMO_PUSH_ALLOWLIST"):
        parse_push_allowlist(raw)


def test_el_tope_diario_por_defecto_es_200_y_se_reinicia_al_dia_siguiente(
    demo_package: None,
) -> None:
    from fiado.demo.limits import (
        DEFAULT_DAILY_CHARGE_LIMIT,
        DemoChargeGuard,
        DemoDailyLimitReached,
        parse_daily_limit,
    )

    assert parse_daily_limit(None) == parse_daily_limit(" ") == DEFAULT_DAILY_CHARGE_LIMIT == 200
    assert parse_daily_limit("50") == 50
    for wrong in ("0", "-3"):
        with pytest.raises(ValueError, match="DEMO_DAILY_CHARGE_LIMIT"):
            parse_daily_limit(wrong)

    windows: list[int] = []

    class Ledger(_Hits):
        def count_hit(self, subject, action, *, window_start, expires_at):  # type: ignore[no-untyped-def]
            windows.append(window_start)
            return super().count_hit(subject, action, window_start=window_start, expires_at=0)

    now = 1_800_000_000
    guard = DemoChargeGuard(ledger=Ledger(), clock=lambda: now, daily_limit=2)  # type: ignore[arg-type]
    guard(Channel.QR, _customer("5555550101"))
    guard(Channel.QR, _customer("5555550101"))
    with pytest.raises(DemoDailyLimitReached) as error:
        guard(Channel.QR, _customer("5555550101"))
    assert isinstance(error.value, TooManyRequests)
    assert 0 < error.value.retry_after <= 24 * 60 * 60
    assert len(set(windows)) == 1 and windows[0] % (24 * 60 * 60) == 0
