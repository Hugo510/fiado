"""El comando de las cuentas de prueba, contra un Cognito de mentira.

`Stubber` valida cada llamada contra el modelo real de la API de Cognito: si un
parámetro no existe o tiene otra forma, la prueba falla. Las contraseñas de
aquí se inventan en cada corrida; ninguna está escrita en el repositorio.
"""

import io
import re
import secrets
from pathlib import Path

import boto3
import pytest
from botocore.stub import Stubber

REPO = Path(__file__).resolve().parents[2]
POOL = "us-east-1_FICTICIO1"


def _password() -> str:
    return f"a1{secrets.token_urlsafe(12)}"


@pytest.fixture
def accounts(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DEMO_MODE", "1")
    from fiado.demo import accounts as module

    return module


@pytest.fixture
def cognito(monkeypatch: pytest.MonkeyPatch):
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(name, "ficticia")
    client = boto3.client("cognito-idp", region_name="us-east-1")
    with Stubber(client) as stub:
        yield client, stub
        stub.assert_no_pending_responses()


def _expect_account(stub: Stubber, email: str, name: str, group: str, password: str) -> None:
    stub.add_response(
        "admin_create_user",
        {"User": {"Username": email}},
        {
            "UserPoolId": POOL,
            "Username": email,
            "UserAttributes": [
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
                {"Name": "name", "Value": name},
            ],
            "MessageAction": "SUPPRESS",
        },
    )
    _expect_password_and_group(stub, email, group, password)


def _expect_password_and_group(stub: Stubber, email: str, group: str, password: str) -> None:
    stub.add_response(
        "admin_set_user_password",
        {},
        {"UserPoolId": POOL, "Username": email, "Password": password, "Permanent": True},
    )
    stub.add_response(
        "admin_add_user_to_group", {}, {"UserPoolId": POOL, "Username": email, "GroupName": group}
    )


def test_crea_las_dos_cuentas_con_las_contrasenas_de_la_entrada_estandar(
    accounts, cognito, capsys
) -> None:
    client, stub = cognito
    owner, employee = _password(), _password()
    _expect_account(stub, "duena@demo.fiado.example", "Dueña de demostración", "owner", owner)
    _expect_account(
        stub, "empleado@demo.fiado.example", "Empleado de demostración", "employee", employee
    )

    code = accounts.main(
        ["--user-pool-id", POOL], cognito=client, stdin=io.StringIO(f"{owner}\n{employee}\n")
    )

    assert code == 0
    printed = capsys.readouterr()
    assert "duena@demo.fiado.example (owner): creada" in printed.out
    assert "empleado@demo.fiado.example (employee): creada" in printed.out
    # Ninguna contraseña sale por pantalla.
    for password in (owner, employee):
        assert password not in printed.out + printed.err


def test_si_la_cuenta_ya_existe_solo_le_cambia_la_contrasena(accounts, cognito, capsys) -> None:
    client, stub = cognito
    owner, employee = _password(), _password()
    stub.add_client_error("admin_create_user", service_error_code="UsernameExistsException")
    _expect_password_and_group(stub, "duena@demo.fiado.example", "owner", owner)
    _expect_account(
        stub, "empleado@demo.fiado.example", "Empleado de demostración", "employee", employee
    )

    assert (
        accounts.main(
            ["--user-pool-id", POOL], cognito=client, stdin=io.StringIO(f"{owner}\n{employee}\n")
        )
        == 0
    )
    assert "ya existía; contraseña cambiada" in capsys.readouterr().out


@pytest.mark.parametrize(
    "lines",
    [
        "",  # nada por la entrada
        "a1bcdefghijk\n",  # falta la segunda
        "corta1\na1bcdefghijkl\n",
        "sinnumerosaqui\na1bcdefghijkl\n",
        "MAYUSCULAS123456\na1bcdefghijkl\n",
        "a1bcdefghijkl\na1bcdefghijkl\n",  # la misma para las dos
    ],
)
def test_una_contrasena_que_no_sirve_no_crea_ninguna_cuenta(
    accounts, cognito, capsys, lines: str
) -> None:
    client, _ = cognito  # sin respuestas preparadas: cualquier llamada fallaría

    code = accounts.main(["--user-pool-id", POOL], cognito=client, stdin=io.StringIO(lines))

    assert code == 2
    assert "No se creó ninguna cuenta" in capsys.readouterr().err


def test_en_una_terminal_las_pide_sin_mostrarlas(accounts) -> None:
    class Terminal(io.StringIO):
        def isatty(self) -> bool:
            return True

    asked: list[str] = []
    typed = iter([_password(), _password()])

    def hidden(prompt: str) -> str:
        asked.append(prompt)
        return next(typed)

    pair = accounts.test_accounts("a@demo.fiado.example", "b@demo.fiado.example")
    passwords = accounts.read_passwords(pair, Terminal(), ask_hidden=hidden)

    assert asked == ["Contraseña de la dueña: ", "Contraseña del empleado: "]
    assert len(passwords) == 2


def test_el_comando_no_acepta_contrasenas_como_argumento(accounts) -> None:
    with pytest.raises(SystemExit):
        accounts.main(["--user-pool-id", POOL, "--owner-password", "a1bcdefghijkl"])


def test_no_hay_contrasenas_de_prueba_escritas_en_el_repositorio() -> None:
    """Ni en la web (página de entrada incluida), ni en fixtures, ni en los ejemplos:
    ninguna contraseña con un valor escrito."""
    literal = re.compile(
        r"(password|contrase[ñn]a)\w*[\"']?\s*[:=]\s*[\"'`][^\"'`\s]{6,}[\"'`]", re.IGNORECASE
    )
    suffixes = {".py", ".ts", ".tsx", ".json", ".mjs", ".md", ".yml", ".html"}
    skip = {"node_modules", ".next", "out", "cdk.out", "__pycache__", "test-results"}
    offenders: list[str] = []
    folders = ("web/src", "web/public", "e2e/tests", "services/tests/fixtures", "scripts", "docs")
    for folder in folders:
        for path in (REPO / folder).rglob("*"):
            if not path.is_file() or path.suffix not in suffixes or skip & set(path.parts):
                continue
            if literal.search(path.read_text(encoding="utf-8", errors="ignore")):
                offenders.append(str(path.relative_to(REPO)))
    assert offenders == []
    assert not literal.search((REPO / ".env.example").read_text(encoding="utf-8"))
