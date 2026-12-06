"""Invoca un handler sin ruta HTTP, como haría `aws lambda invoke`.

python -m fiado_local.invoke pey_ops '{"action": "create_qr", "amountCents": 1}'
python -m fiado_local.invoke pey_ops '{"action": "verify", "channel": "QR", "reference": "..."}'
"""

import importlib
import json
import sys

from fiado_local.env import load_env, require_local
from fiado_local.server import LambdaContext


def invoke(name: str, payload: dict) -> dict:
    require_local()
    module = importlib.import_module(f"fiado.entrypoints.{name}")
    return module.handler(payload, LambdaContext(name))


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    load_env()
    result = invoke(sys.argv[1], json.loads(sys.argv[2]))
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
