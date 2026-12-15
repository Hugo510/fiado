"""Servidor HTTP de desarrollo. Hace el papel de API Gateway en local.

Expone las rutas de `services/local/routes.json`, que una prueba de infra
compara con las de CDK, e invoca los mismos handlers de Lambda con un evento
de HTTP API en formato 2.0. Los handlers no saben que corren en local.

Solo para desarrollo: un proceso, sin TLS y con usuarios ficticios.
"""

import importlib
import json
import os
import re
import time
import uuid
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from fiado.demo_mode import demo_mode_enabled
from fiado.entrypoints.tenancy import self_service_enabled
from fiado_local.env import load_env, require_local
from fiado_local.identity import DevIdentity

ROUTES_PATH = Path(__file__).resolve().parents[1] / "routes.json"
DEMO_ROUTES_PATH = ROUTES_PATH.with_name("routes.demo.json")
STORES_ROUTES_PATH = ROUTES_PATH.with_name("routes.stores.json")
DEFAULT_PORT = 8787
MAX_REQUEST_BYTES = 10 * 1024 * 1024  # el mismo tope que API Gateway
_CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "authorization,content-type,idempotency-key",
    "access-control-max-age": "3600",
}


def load_routes() -> dict[str, dict[str, Any]]:
    """Las rutas del despliegue normal; con `DEMO_MODE`, además las de demostración."""
    routes = json.loads(ROUTES_PATH.read_text(encoding="utf-8"))
    if demo_mode_enabled():
        routes |= json.loads(DEMO_ROUTES_PATH.read_text(encoding="utf-8"))
    if self_service_enabled():
        routes |= json.loads(STORES_ROUTES_PATH.read_text(encoding="utf-8"))
    return routes


def match_route(
    routes: dict[str, dict[str, Any]], method: str, path: str
) -> tuple[str, dict[str, Any], dict[str, str]] | None:
    """Busca la ruta como API Gateway: primero exacta, después con `{parámetros}`.

    Devuelve `(clave de ruta, ruta, parámetros de la dirección)`.
    """
    exact = routes.get(f"{method} {path}")
    if exact is not None:
        return f"{method} {path}", exact, {}
    for key, route in routes.items():
        route_method, _, template = key.partition(" ")
        if route_method != method or "{" not in template:
            continue
        pattern = re.sub(r"\\\{(\w+)\\\}", r"(?P<\1>[^/]+)", re.escape(template))
        found = re.fullmatch(pattern, path)
        if found:
            return key, route, found.groupdict()
    return None


def _resolve(dotted: str) -> Callable[[dict[str, Any], object], dict[str, Any]]:
    module, _, name = dotted.rpartition(".")
    return getattr(importlib.import_module(module), name)


class LambdaContext:
    """Lo mínimo del contexto de Lambda que usan los handlers y Powertools."""

    def __init__(self, function_name: str) -> None:
        self.function_name = function_name
        self.memory_limit_in_mb = 512
        self.invoked_function_arn = f"arn:aws:lambda:local:000000000000:function:{function_name}"
        self.aws_request_id = str(uuid.uuid4())


def http_api_event(
    *,
    method: str,
    path: str,
    query: str,
    headers: dict[str, str],
    body: bytes,
    claims: dict[str, str] | None,
    route_key: str | None = None,
    path_parameters: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Evento de API Gateway HTTP API, formato de carga 2.0."""
    request_context: dict[str, Any] = {
        "http": {"method": method, "path": path, "sourceIp": "127.0.0.1"},
        "requestId": str(uuid.uuid4()),
        "routeKey": route_key or f"{method} {path}",
        "stage": "$default",
        "timeEpoch": int(time.time() * 1000),
    }
    if claims is not None:
        request_context["authorizer"] = {"jwt": {"claims": claims, "scopes": None}}
    event: dict[str, Any] = {
        "version": "2.0",
        "routeKey": route_key or f"{method} {path}",
        "rawPath": path,
        "rawQueryString": query,
        "queryStringParameters": {
            name: ",".join(values) for name, values in parse_qs(query).items()
        }
        or None,
        "pathParameters": path_parameters or None,
        "headers": headers,
        "requestContext": request_context,
        # El cuerpo viaja tal cual: la firma del webhook se calcula sobre él.
        "body": body.decode("utf-8") if body else None,
        "isBase64Encoded": False,
    }
    return event


def make_handler(
    routes: dict[str, dict[str, Any]], identity: DevIdentity
) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_OPTIONS(self) -> None:  # noqa: N802
            self._send(204, {}, b"")

        def do_GET(self) -> None:  # noqa: N802
            self._dispatch("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._dispatch("POST")

        def do_PUT(self) -> None:  # noqa: N802
            self._dispatch("PUT")

        def do_DELETE(self) -> None:  # noqa: N802
            self._dispatch("DELETE")

        def _dispatch(self, method: str) -> None:
            url = urlsplit(self.path)
            matched = match_route(routes, method, url.path)
            if matched is None:
                self._json(404, {"message": "Not Found"})
                return
            route_key, route, path_parameters = matched

            length = int(self.headers.get("content-length") or 0)
            if length > MAX_REQUEST_BYTES:
                self._json(413, {"message": "Request Entity Too Large"})
                return
            body = self.rfile.read(length) if length else b""
            headers = {name.lower(): value for name, value in self.headers.items()}

            claims = None
            if route["auth"]:
                user = identity.authenticate(headers.get("authorization"))
                if user is None:
                    self._json(401, {"message": "Unauthorized"})
                    return
                claims = user.claims()

            event = http_api_event(
                method=method,
                path=url.path,
                query=url.query,
                headers=headers,
                body=body,
                claims=claims,
                route_key=route_key,
                path_parameters=path_parameters,
            )
            try:
                result = _resolve(route["handler"])(event, LambdaContext(route["handler"]))
            except Exception as error:  # noqa: BLE001 - igual que API Gateway ante un fallo
                print(f"[local] {method} {url.path} falló: {type(error).__name__}: {error}")
                self._json(500, {"message": "Internal Server Error"})
                return
            payload = result.get("body") or ""
            self._send(
                int(result.get("statusCode", 200)),
                result.get("headers") or {},
                payload.encode("utf-8"),
            )

        def _json(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self._send(status, {"content-type": "application/json"}, body)

        def _send(self, status: int, headers: dict[str, str], body: bytes) -> None:
            self.send_response(status)
            for name, value in {**_CORS, **headers, "content-length": str(len(body))}.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            print(f"[local] {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

    return Handler


def create_server(port: int = DEFAULT_PORT, host: str = "127.0.0.1") -> ThreadingHTTPServer:
    """Construye el servidor. Falla aquí, al arrancar, si el entorno no es local."""
    require_local()
    return ThreadingHTTPServer((host, port), make_handler(load_routes(), DevIdentity()))


def main() -> None:
    load_env()
    port = int(os.environ.get("LOCAL_API_PORT", DEFAULT_PORT))
    server = create_server(port)
    mode = os.environ.get("FIADO_PAYMENTS_MODE")
    print(f"[local] API en http://localhost:{port} (pagos: {mode})")
    for route in load_routes():
        print(f"[local]   {route}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
