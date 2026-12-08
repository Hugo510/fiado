"""Ruta de salud: comprueba que API Gateway y Lambda están conectados.

En la tienda de demostración además lo dice (`demo`), para que la página de
entrada muestre su franja antes de que haya sesión.
"""

import json
from typing import Any

from fiado.demo_mode import demo_mode_enabled


def handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    body: dict[str, Any] = {"status": "ok", "service": "fiado"}
    if demo_mode_enabled():
        body["demo"] = True
    return {
        "statusCode": 200,
        "headers": {"content-type": "application/json"},
        "body": json.dumps(body),
    }
