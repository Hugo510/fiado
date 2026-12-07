"""Métricas en CloudWatch por el formato de métricas embebidas (EMF).

Cada métrica es un renglón JSON en la salida estándar de la Lambda, que
CloudWatch convierte en métrica sin llamadas de red. Powertools agrega la
dimensión `service` con el nombre de la función (`POWERTOOLS_SERVICE_NAME`).
"""

from aws_lambda_powertools import single_metric
from aws_lambda_powertools.metrics import MetricUnit

NAMESPACE = "Fiado"


class EmfTelemetry:
    def __init__(self, namespace: str = NAMESPACE) -> None:
        self._namespace = namespace

    def count(self, name: str, value: int = 1, **dimensions: str) -> None:
        self._emit(name, MetricUnit.Count, value, dimensions)

    def duration(self, name: str, milliseconds: float, **dimensions: str) -> None:
        self._emit(name, MetricUnit.Milliseconds, milliseconds, dimensions)

    def _emit(self, name: str, unit: MetricUnit, value: float, dimensions: dict[str, str]) -> None:
        with single_metric(name=name, unit=unit, value=value, namespace=self._namespace) as metric:
            for dimension, text in dimensions.items():
                metric.add_dimension(name=dimension, value=text)
