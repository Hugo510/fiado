"""Raíz de composición: decide qué adaptadores usan los handlers.

Los handlers no saben si corren en AWS o en local; piden aquí sus casos de uso.
El modo de pagos se elige con `FIADO_PAYMENTS_MODE`:

- `aws` (por defecto): pey real, secretos en Parameter Store de AWS.
- `pey`: pey real desde local, secretos en variables de entorno (`.env.local`).
- `simulator`: simulador de pey, sin red ni dinero.

Los dos modos locales se niegan a arrancar dentro de Lambda. DynamoDB se
redirige a DynamoDB Local con la variable estándar `AWS_ENDPOINT_URL_DYNAMODB`,
que boto3 lee por su cuenta.
"""

import itertools
import os
import secrets
import time
from collections.abc import Callable
from enum import StrEnum
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any

from aws_lambda_powertools import Logger

from fiado.application.charges import Charges, ChargeSettings
from fiado.application.customers import Customers
from fiado.application.dashboard import Dashboards
from fiado.application.disputes import Disputes
from fiado.application.exceptions import Exceptions
from fiado.application.links import Links
from fiado.application.paydays import Paydays
from fiado.application.ports import Ledger, PeyGateway
from fiado.application.public_account import PublicAccess
from fiado.application.rate_limits import RateLimiter
from fiado.application.receipts import Receipts
from fiado.application.receive_pey_webhook import ReceivePeyWebhook
from fiado.application.record_payments import RecordPeyPayments
from fiado.application.settings import Settings
from fiado.application.summary import DEFAULT_TIMEZONE, Summaries, business_zone
from fiado.application.telemetry import NoTelemetry, Telemetry
from fiado.application.verify_payment import VerifyPeyPayment
from fiado.demo_mode import DEMO_STORE_NAME, demo_mode_enabled, require_demo_store
from fiado.domain.charges import DEFAULT_MIN_PARTIAL_CENTS
from fiado.domain.ids import time_ordered_id
from fiado.domain.links import LinkSigner
from fiado.domain.receipts import new_folio
from fiado.domain.roles import Actor
from fiado.domain.settings import StoreSettings
from fiado.entrypoints.tenancy import (
    current_store_id,
    is_installation_store,
    per_store,
    self_service_enabled,
)
from fiado.infrastructure.clock import SimulatedClock

if TYPE_CHECKING:  # el paquete de demostración no se importa al cargar este módulo
    from fiado.application.ports import StoreDirectory
    from fiado.application.stores import RefreshBankAccounts, Stores
    from fiado.demo.payments import SimulatePayment
    from fiado.demo.reset import ResetDemo
    from fiado.demo.seed import DemoSeed, SeedMoment
    from fiado.domain.stores import Store
    from fiado.seeding.girasol import GirasolSeed

PAYMENTS_MODE_VARIABLE = "FIADO_PAYMENTS_MODE"

logger = Logger(service="fiado-bootstrap")


@cache
def demo_mode() -> bool:
    """Si este despliegue es la tienda de demostración. Se decide al desplegar.

    Con `DEMO_MODE` activo la aplicación solo atiende al negocio de
    demostración: con cualquier otro identificador se niega a arrancar.
    """
    enabled = demo_mode_enabled()
    if enabled:
        require_demo_store(os.environ.get("STORE_ID", ""))
    return enabled


class PaymentsMode(StrEnum):
    AWS = "aws"
    PEY = "pey"
    SIMULATOR = "simulator"


class UnsafeConfiguration(RuntimeError):
    """Se pidió un adaptador de desarrollo en un entorno que no es local."""


def running_in_lambda() -> bool:
    return bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))


def payments_mode() -> PaymentsMode:
    raw = os.environ.get(PAYMENTS_MODE_VARIABLE, PaymentsMode.AWS.value).strip().lower()
    try:
        mode = PaymentsMode(raw)
    except ValueError:
        valid = ", ".join(m.value for m in PaymentsMode)
        raise UnsafeConfiguration(
            f"{PAYMENTS_MODE_VARIABLE}={raw!r} no es válido ({valid})"
        ) from None
    if mode is not PaymentsMode.AWS and running_in_lambda():
        raise UnsafeConfiguration(
            f"{PAYMENTS_MODE_VARIABLE}={mode.value} es solo para desarrollo local "
            "y no puede usarse dentro de Lambda"
        )
    return mode


def _secret(aws_id_variable: str, local_variable: str) -> Callable[[], str]:
    """Secreto desde Parameter Store en AWS o desde el entorno en local."""
    if payments_mode() is PaymentsMode.AWS:
        from fiado.infrastructure.secrets import ParameterStoreSecret

        return ParameterStoreSecret(os.environ[aws_id_variable])
    from fiado.infrastructure.env_secrets import EnvSecret

    return EnvSecret(local_variable)


def webhook_secret() -> Callable[[], str]:
    return _secret("WEBHOOK_SECRET_ID", "PEY_WEBHOOK_SECRET")


LINKED_BANK_ACCOUNT = "cuenta vinculada a la API key"
CONFIGURED_BANK_ACCOUNT = "bankAccountId configurado"


class OptionalBankAccount:
    """El `bankAccountId` de pey, que es opcional.

    Si el parámetro no existe o vale el marcador, devuelve `None` y el cobro
    viaja sin `bankAccountId`: pey lo deposita en la cuenta CoDi vinculada a la
    API key. Cualquier otra falla al leerlo (permisos, red) sigue siendo error.

    Deja en el registro, una vez por arranque, cuál de las dos cuentas se usa.
    El identificador nunca se registra.
    """

    def __init__(self, secret: Callable[[], str]) -> None:
        self._secret = secret
        self._announced: str | None = None

    def __call__(self) -> str | None:
        from fiado.infrastructure.secrets import SecretNotConfigured

        try:
            value: str | None = self._secret()
        except SecretNotConfigured:
            value = None
        source = CONFIGURED_BANK_ACCOUNT if value else LINKED_BANK_ACCOUNT
        if source != self._announced:
            logger.info("pey_bank_account", extra={"bank_account": source})
            self._announced = source
        return value


@per_store
def bank_account_id() -> Callable[[], str | None]:
    if not is_installation_store():
        # Una tienda dada de alta cobra en su propia cuenta, y solo si ya está activa.
        store_id = current_store_id()
        return lambda: stores().require_collecting(store_id).pey_id
    if payments_mode() is PaymentsMode.SIMULATOR:
        return lambda: None  # el simulador no tiene cuentas
    return OptionalBankAccount(_secret("PEY_BANK_ACCOUNT_SECRET_ID", "PEY_BANK_ACCOUNT_ID"))


SIMULATED_CLOCK_VARIABLE = "FIADO_SIMULATED_CLOCK"


@cache
def simulated_clock() -> SimulatedClock | None:
    """El reloj simulado de desarrollo, si `FIADO_SIMULATED_CLOCK` dice dónde guardarlo.

    Lo comparten la API local y los comandos. Se niega a existir dentro de Lambda.
    """
    path = os.environ.get(SIMULATED_CLOCK_VARIABLE, "").strip()
    if not path:
        return None
    if running_in_lambda():
        raise UnsafeConfiguration(
            f"{SIMULATED_CLOCK_VARIABLE} es solo para desarrollo local "
            "y no puede usarse dentro de Lambda"
        )
    return SimulatedClock(Path(path))


def _clock() -> int:
    simulated = simulated_clock()
    return simulated() if simulated is not None else int(time.time())


def now() -> int:
    """La hora de la aplicación, en segundos Unix: la misma que ven los casos de uso."""
    return _clock()


@cache
def telemetry() -> Telemetry:
    """Métricas de operación. Solo dentro de Lambda: en local no se registra nada."""
    if not running_in_lambda():
        return NoTelemetry()
    from fiado.infrastructure.emf_telemetry import EmfTelemetry

    return EmfTelemetry()


@cache
def pey_gateway() -> PeyGateway:
    if payments_mode() is PaymentsMode.SIMULATOR:
        from fiado.infrastructure.pey_simulator import SimulatedPeyGateway

        return SimulatedPeyGateway(state_path=Path(os.environ["PEY_SIMULATOR_STATE"]), clock=_clock)
    from fiado.infrastructure.measured_pey import MeasuredPeyGateway
    from fiado.infrastructure.pey_client import PeyClient

    client = PeyClient(api_key=_secret("PEY_API_KEY_SECRET_ID", "PEY_API_KEY"))
    return MeasuredPeyGateway(client, telemetry())  # type: ignore[return-value]


def _new_id() -> str:
    """Identificador propio: ordenable por fecha de creación y difícil de adivinar.

    Tras el segundo lleva el milisegundo: dos notas anotadas en el mismo
    segundo conservan su orden, que decide cuál se paga primero.
    """
    now = time.time()
    return time_ordered_id(int(now), f"{int(now * 1000) % 1000:03x}{secrets.token_hex(5)}")


def _new_receipt_id(issued_at: int) -> str:
    """Empieza con el momento en que se registró el pago: el corte lee por rango."""
    return time_ordered_id(issued_at, secrets.token_hex(6))


def _new_folio() -> str:
    return new_folio(secrets.choice)


def store_name() -> str:
    if demo_mode():
        return DEMO_STORE_NAME
    registered = registered_store()
    if registered is not None:
        return registered.name
    return os.environ.get("STORE_NAME") or "Mi negocio"


def link_key() -> Callable[[], str]:
    """Llave con la que se firman los enlaces de Mi cuenta y de comprobantes."""
    return _secret("LINK_KEY_SECRET_ID", "LINK_SIGNING_KEY")


@cache
def _link_key() -> Callable[[], str]:
    return link_key()


def link_signer() -> LinkSigner:
    # La llave se lee al usarla (con su propia caché): si aún no se cargó, la
    # ruta responde "no está listo" en vez de romper el arranque.
    return LinkSigner(
        key=_link_key()(), store_id=current_store_id(), routed=not is_installation_store()
    )


def _default_settings() -> StoreSettings:
    """Valores de la instalación; lo guardado en Ajustes manda sobre ellos."""
    return StoreSettings(
        store_name=store_name(),
        timezone=os.environ.get("STORE_TIMEZONE", "").strip() or DEFAULT_TIMEZONE,
        min_partial_cents=min_partial_cents(),
    )


@per_store
def settings() -> Settings:
    return Settings(ledger=ledger(), defaults=_default_settings)


@per_store
def paydays() -> Paydays:
    return Paydays(ledger=ledger(), charges=charges, settings=settings(), clock=_clock)


@per_store
def links() -> Links:
    return Links(ledger=ledger(), signer=link_signer, settings=settings(), clock=_clock)


@per_store
def public_access() -> PublicAccess:
    return PublicAccess(
        ledger=ledger(),
        signer=link_signer,
        settings=settings(),
        limiter=RateLimiter(ledger=ledger(), clock=_clock),
        clock=_clock,
        charges=charges,
        paydays=paydays,
        disputes=disputes,
    )


@per_store
def disputes() -> Disputes:
    return Disputes(
        ledger=ledger(),
        clock=_clock,
        expire_due_of=lambda customer_id: charges().expire_due_of(customer_id),
    )


def api_key_id() -> str | None:
    """Identificador (no secreto) de la llave de pey de esta instalación.

    Sirve para rechazar avisos de otra llave. Si no se configura, esa
    comprobación no se hace. El simulador usa siempre el suyo.
    """
    configured = os.environ.get("PEY_API_KEY_ID", "").strip()
    if configured:
        return configured
    if payments_mode() is PaymentsMode.SIMULATOR:
        from fiado.infrastructure.pey_simulator import SIMULATED_API_KEY_ID

        return SIMULATED_API_KEY_ID
    return None


@cache
def _dynamodb() -> object:
    import boto3

    return boto3.client("dynamodb")


@per_store
def ledger() -> Ledger:
    from fiado.infrastructure.dynamodb_ledger import DynamoDbLedger

    demo_mode()  # con la demostración activa, solo el negocio de demostración
    return DynamoDbLedger(
        client=_dynamodb(), table_name=os.environ["TABLE_NAME"], store_id=current_store_id()
    )


@per_store
def payment_recorder() -> RecordPeyPayments:
    from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox

    demo = demo_mode()
    return RecordPeyPayments(
        inbox=DynamoDbPaymentInbox(
            client=_dynamodb(), table_name=os.environ["TABLE_NAME"], allow_demo=demo
        ),
        ledger=ledger(),
        store_id=current_store_id(),
        clock=_clock,
        new_receipt_id=_new_receipt_id,
        new_folio=_new_folio,
        api_key_id=api_key_id,
        telemetry=telemetry(),
        demo_mode=demo,
    )


@per_store
def customers() -> Customers:
    return Customers(
        ledger=ledger(),
        clock=_clock,
        new_id=_new_id,
        credit_limits_enabled=settings().credit_limits_enabled,
    )


@per_store
def summaries() -> Summaries:
    # Zona horaria del negocio (nombre IANA). Decide qué día cuenta cada pago.
    zone = business_zone(os.environ.get("STORE_TIMEZONE", "").strip() or None)
    return Summaries(ledger=ledger(), clock=_clock, zone=zone)


@per_store
def dashboards() -> Dashboards:
    zone = business_zone(os.environ.get("STORE_TIMEZONE", "").strip() or None)
    return Dashboards(ledger=ledger(), clock=_clock, zone=zone)


@per_store
def receipts() -> Receipts:
    return Receipts(ledger=ledger())


@per_store
def exceptions() -> Exceptions:
    return Exceptions(ledger=ledger(), clock=_clock)


def min_partial_cents() -> int:
    """Abono mínimo de la instalación. `MIN_PARTIAL_CENTS`; por defecto $10.00.

    El dueño puede cambiarlo en Ajustes; el vigente sale de `settings()`.
    """
    configured = os.environ.get("MIN_PARTIAL_CENTS", "").strip()
    if not configured:
        return DEFAULT_MIN_PARTIAL_CENTS
    value = int(configured)
    if value < 1:
        raise ValueError("MIN_PARTIAL_CENTS debe ser un entero de centavos mayor a cero")
    return value


@per_store
def charges() -> Charges:
    return Charges(
        ledger=ledger(),
        pey=pey_gateway,
        verifier=verify_pey_payment,
        settings=ChargeSettings(
            store_id=current_store_id(),
            bank_account_id=bank_account_id(),
            web_url=os.environ.get("WEB_URL") or None,
            min_partial_cents=settings().min_partial_cents,
            payment_link_enabled=payment_link_enabled,
            **_demo_charge_rules(),
            **_registered_store_rules(),
        ),
        clock=_clock,
        new_id=_new_id,
    )


def payment_link_enabled() -> bool:
    """El link de pago de pey no acepta cuenta destino: caería en la cuenta de la
    instalación. Por eso una tienda dada de alta no lo ofrece, diga lo que diga su ajuste."""
    return is_installation_store() and settings().payment_link_enabled()


def _registered_store_rules() -> dict[str, Any]:
    """Una tienda dada de alta no crea cobros hasta que su cuenta está activa en CoDi."""
    if is_installation_store():
        return {}
    store_id = current_store_id()

    def guard(channel: object, customer: object) -> None:
        stores().require_collecting(store_id)

    return {"before_new_charge": guard}


# --- Alta de tiendas -------------------------------------------------------------------


@cache
def store_directory() -> "StoreDirectory":
    from fiado.infrastructure.dynamodb_stores import DynamoDbStoreDirectory

    return DynamoDbStoreDirectory(client=_dynamodb(), table_name=os.environ["TABLE_NAME"])


def _new_store_id() -> str:
    return f"t{secrets.token_hex(8)}"


@cache
def stores() -> "Stores":
    from fiado.application.stores import Stores

    if demo_mode() and self_service_enabled():
        raise UnsafeConfiguration("La tienda de demostración no admite el alta de tiendas")
    return Stores(
        directory=store_directory(), pey=pey_gateway, clock=_clock, new_store_id=_new_store_id
    )


def refresh_bank_accounts() -> "RefreshBankAccounts":
    from fiado.application.stores import RefreshBankAccounts

    return RefreshBankAccounts(directory=store_directory(), pey=pey_gateway, clock=_clock)


def known_store_id(candidate: object) -> str | None:
    """`candidate` si es un negocio dado de alta aquí; si no, `None` (el de la instalación)."""
    from fiado.domain.stores import is_store_id

    if not self_service_enabled() or not is_store_id(candidate):
        return None
    assert isinstance(candidate, str)
    return candidate if stores().get(candidate) is not None else None


def served_store_ids() -> list[str | None]:
    """Los negocios que atienden los procesos que corren solos: primero el de la instalación."""
    if not self_service_enabled():
        return [None]
    return [None, *store_directory().list_ids()]


def registered_store() -> "Store | None":
    """El negocio que se atiende, si nació por alta propia. `None` para el de la instalación."""
    if is_installation_store():
        return None
    return stores().get(current_store_id())


def _demo_charge_rules() -> dict[str, Any]:
    """En la demostración, cada cobro nuevo pasa por su lista de celulares y su tope."""
    if not demo_mode():
        return {}
    from fiado.demo.limits import (
        DAILY_CHARGE_LIMIT_VARIABLE,
        PUSH_ALLOWLIST_VARIABLE,
        DemoChargeGuard,
        parse_daily_limit,
        parse_push_allowlist,
    )

    guard = DemoChargeGuard(
        ledger=ledger(),
        clock=_clock,
        push_allowlist=parse_push_allowlist(os.environ.get(PUSH_ALLOWLIST_VARIABLE)),
        daily_limit=parse_daily_limit(os.environ.get(DAILY_CHARGE_LIMIT_VARIABLE)),
    )
    return {"before_new_charge": guard}


# --- Datos de ejemplo en una tienda real -----------------------------------------------


def jurado_seed(owner: Actor, employee: Actor) -> "GirasolSeed":
    """«Tienda El Girasol» en este negocio, sin pagos simulados y sin hablar con pey.

    No importa `fiado.demo`: en una tienda real no existe el pago de demostración.
    Lo que ya hay no se toca; un cliente cuyo celular ya existe se salta.
    """
    from fiado.seeding.girasol import GirasolSeed, SeedMoment

    def moment_at(moment: int) -> SeedMoment:
        def clock() -> int:
            return moment

        def new_id() -> str:
            return time_ordered_id(moment, f"{next(_seed_turn) % 4096:03x}{secrets.token_hex(5)}")

        return SeedMoment(
            customers=Customers(ledger=ledger(), clock=clock, new_id=new_id),
            # Fijar el día de pago no cobra: el cobro lo manda después el proceso de siempre.
            paydays=Paydays(ledger=ledger(), charges=charges, settings=settings(), clock=clock),
            disputes=Disputes(ledger=ledger(), clock=clock),
        )

    zone = business_zone(os.environ.get("STORE_TIMEZONE", "").strip() or None)
    return GirasolSeed(
        at=moment_at,
        clock=_clock,
        zone=zone,
        owner=owner,
        employee=employee,
        simulate_payments=False,
    )


# --- Tienda de demostración ---------------------------------------------------------
# Todo lo de abajo importa `fiado.demo`, que se niega a cargarse sin `DEMO_MODE`.


@per_store
def simulate_payment() -> "SimulatePayment":
    from fiado.demo.payments import SimulatePayment

    return SimulatePayment(
        ledger=ledger(),
        recorder=payment_recorder(),
        store_id=current_store_id(),
        api_key_id=api_key_id,
        clock=_clock,
        new_token=lambda: secrets.token_hex(8),
    )


def _seed_moment(moment: int) -> "SeedMoment":
    """Los casos de uso con el reloj detenido en `moment`, para sembrar el pasado."""
    from fiado.demo.gateway import SeedPeyGateway
    from fiado.demo.payments import SimulatePayment
    from fiado.demo.seed import SeedMoment
    from fiado.infrastructure.dynamodb_payment_inbox import DynamoDbPaymentInbox

    def clock() -> int:
        return moment

    def new_id() -> str:
        # Ordenado por el momento sembrado; dentro del mismo segundo, por turno.
        return time_ordered_id(moment, f"{next(_seed_turn) % 4096:03x}{secrets.token_hex(5)}")

    store_id = current_store_id()
    gateway = SeedPeyGateway(new_token=lambda: secrets.token_hex(8))
    recorder = RecordPeyPayments(
        inbox=DynamoDbPaymentInbox(
            client=_dynamodb(), table_name=os.environ["TABLE_NAME"], allow_demo=True
        ),
        ledger=ledger(),
        store_id=store_id,
        clock=clock,
        new_receipt_id=_new_receipt_id,
        new_folio=_new_folio,
        api_key_id=api_key_id,
        telemetry=NoTelemetry(),
        demo_mode=True,
    )
    seeded_charges = Charges(
        ledger=ledger(),
        pey=lambda: gateway,  # type: ignore[arg-type, return-value]
        verifier=verify_pey_payment,
        settings=ChargeSettings(
            store_id=store_id, bank_account_id=lambda: None, min_partial_cents=lambda: 1
        ),
        clock=clock,
        new_id=new_id,
    )
    return SeedMoment(
        customers=Customers(ledger=ledger(), clock=clock, new_id=new_id),
        charges=seeded_charges,
        simulate=SimulatePayment(
            ledger=ledger(),
            recorder=recorder,
            store_id=store_id,
            api_key_id=api_key_id,
            clock=clock,
            new_token=lambda: secrets.token_hex(8),
        ),
        paydays=Paydays(
            ledger=ledger(), charges=lambda: seeded_charges, settings=settings(), clock=clock
        ),
        disputes=Disputes(ledger=ledger(), clock=clock),
    )


_seed_turn = itertools.count()


def demo_seed() -> "DemoSeed":
    from fiado.demo.seed import DemoSeed

    zone = business_zone(os.environ.get("STORE_TIMEZONE", "").strip() or None)
    return DemoSeed(at=_seed_moment, clock=_clock, zone=zone)


def reset_demo() -> "ResetDemo":
    """Borra lo del negocio de demostración y lo vuelve a sembrar."""
    from fiado.demo.reset import DemoPartition, ResetDemo

    store_id = current_store_id()
    partition = DemoPartition(
        client=_dynamodb(), table_name=os.environ["TABLE_NAME"], store_id=store_id
    )
    return ResetDemo(store_id=store_id, purge=partition.purge, seed=lambda: demo_seed().execute())


@per_store
def receive_pey_webhook() -> ReceivePeyWebhook:
    # La firma se verifica siempre, también en local y con el simulador.
    from fiado.infrastructure.webhook_verifier import (
        SECRET_FORMAT_VARIABLE,
        StandardWebhooksVerifier,
        parse_secret_format,
    )

    secret_format = parse_secret_format(os.environ.get(SECRET_FORMAT_VARIABLE))
    return ReceivePeyWebhook(
        verifier=StandardWebhooksVerifier(webhook_secret(), secret_format),
        recorder=payment_recorder(),
    )


@per_store
def verify_pey_payment() -> VerifyPeyPayment:
    return VerifyPeyPayment(pey=pey_gateway(), recorder=payment_recorder(), sleep=time.sleep)


def reset() -> None:
    """Olvida los adaptadores construidos. Para pruebas que cambian el entorno."""
    for factory in (
        demo_mode,
        bank_account_id,
        simulate_payment,
        telemetry,
        pey_gateway,
        payment_recorder,
        receive_pey_webhook,
        verify_pey_payment,
        _dynamodb,
        ledger,
        customers,
        charges,
        summaries,
        dashboards,
        receipts,
        exceptions,
        settings,
        links,
        public_access,
        disputes,
        paydays,
        simulated_clock,
        _link_key,
        store_directory,
        stores,
    ):
        factory.cache_clear()
