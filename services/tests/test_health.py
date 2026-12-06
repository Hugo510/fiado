import json

from fiado.entrypoints.health import handler


def test_health_responde_ok() -> None:
    response = handler({}, None)

    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "ok", "service": "fiado"}
