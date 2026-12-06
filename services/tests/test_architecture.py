"""Vigila la regla de dependencias de la arquitectura limpia."""

import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "fiado"

# Capa -> capas internas que tiene prohibido importar.
FORBIDDEN = {
    "domain": {"application", "infrastructure", "entrypoints"},
    "application": {"infrastructure", "entrypoints"},
    "infrastructure": {"entrypoints"},
}
# El dominio solo usa la biblioteca estándar.
DOMAIN_FORBIDDEN_ROOTS = {"boto3", "botocore", "aws_lambda_powertools", "standardwebhooks"}


def _imports(path: Path) -> set[str]:
    names: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            names.add(node.module)
    return names


def test_las_capas_respetan_la_regla_de_dependencias() -> None:
    violations: list[str] = []
    for layer, forbidden in FORBIDDEN.items():
        for path in (SRC / layer).rglob("*.py"):
            for name in _imports(path):
                parts = name.split(".")
                if parts[0] == "fiado" and len(parts) > 1 and parts[1] in forbidden:
                    violations.append(f"{path.relative_to(SRC)} importa {name}")
                if layer == "domain" and parts[0] in DOMAIN_FORBIDDEN_ROOTS:
                    violations.append(f"{path.relative_to(SRC)} importa {name}")

    assert violations == []
