"""Métricas de operación: qué se cuenta y con qué nombre.

Los casos de uso solo conocen el puerto `Telemetry`. Las dimensiones son
siempre valores de un conjunto pequeño y fijo (origen, motivo, operación):
nunca un cliente, un cobro ni ningún dato personal.
"""

from typing import Protocol

PAYMENT_SETTLED = "PaymentSettled"
"""Un pago que saldó o abonó. Dimensión `origin`: COUNTER, CUSTOMER o PAYDAY."""
LATE_PAYMENT_APPLIED = "LatePaymentApplied"
"""Un pago recibido fuera de tiempo que se aplicó al saldo del cliente."""
PAYMENT_EXCEPTION = "PaymentException"
"""Un pago o un aviso que fue a «Por revisar». Dimensión `reason`."""
PAYDAY_PUSH_SENT = "PaydayPushSent"
PAYDAY_PUSH_FAILED = "PaydayPushFailed"
"""Solicitudes automáticas del día de pago: enviadas y rechazadas por pey."""
EXCEPTIONS_OPEN_OVER_ONE_DAY = "ExceptionsOpenOverOneDay"
"""Casos de «Por revisar» abiertos hace más de un día, medidos en cada ejecución."""
PUBLIC_RESPONSE_4XX = "PublicResponse4xx"
PUBLIC_RESPONSE_429 = "PublicResponse429"
"""Respuestas de las rutas públicas: rechazos y cortes por límite."""
PEY_LATENCY = "PeyLatency"
PEY_ERROR = "PeyError"
"""Llamadas a pey. Dimensión `operation`: el nombre de la operación del puerto."""
WEBHOOK_SERVER_ERROR = "WebhookServerError"
"""El webhook respondió 5xx: pey va a reintentar."""


class Telemetry(Protocol):
    def count(self, name: str, value: int = 1, **dimensions: str) -> None:
        """Suma `value` a un contador (o fija el valor de una medida puntual)."""

    def duration(self, name: str, milliseconds: float, **dimensions: str) -> None:
        """Registra cuánto tardó algo."""


class NoTelemetry:
    """No registra nada: local y pruebas."""

    def count(self, name: str, value: int = 1, **dimensions: str) -> None:
        return None

    def duration(self, name: str, milliseconds: float, **dimensions: str) -> None:
        return None
