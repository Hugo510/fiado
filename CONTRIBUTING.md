# Cómo contribuir

Fiado es el proyecto del equipo AMIR para el Hackatón México 2026. El código se publica para su revisión (ve [LICENSE](LICENSE)); esta guía describe cómo trabaja el equipo en el repositorio.

## Correr en local

No hace falta cuenta de AWS ni de pey. Con Node.js 22, Python 3.13 y Docker (solo para DynamoDB Local):

```bash
npm run dev   # API en :8787 y web en :3000, con DynamoDB Local y un simulador de pey
```

La preparación completa, el simulador de webhooks firmados y las cuentas de desarrollo están en la [guía de desarrollo local](docs/desarrollo-local.md).

## Pruebas

Corre lo que toca tu cambio antes de abrir el PR:

| Qué | Comando |
| --- | --- |
| Servicios (Python) | `npm run test:services` |
| Lint y formato de servicios | `ruff check .` y `ruff format --check .` en `services/` |
| Web | `npm run lint`, `npm test` y `npm run build` en `web/` |
| Infraestructura | `npm run typecheck`, `npm test` y `npm run synth` en `infra/` |
| Punta a punta | `npm run test:e2e` y `npm run test:e2e:demo` |
| Secretos | `gitleaks git .` (usa [.gitleaks.toml](.gitleaks.toml)) |

## Commits

- [Conventional Commits](https://www.conventionalcommits.org/), en español: `feat(web): ...`, `fix(services): ...`, `docs: ...`.
- Los montos se manejan en centavos, como enteros.
- Solo datos ficticios en el código, las pruebas, las capturas y los commits. Nunca llaves, secretos ni datos personales reales.

## Flujo de PR

1. Crea una rama desde `main`. Nada se sube directo a `main`.
2. Abre el PR con la [plantilla](.github/pull_request_template.md) y explica qué cambia y cómo lo probaste.
3. El PR se fusiona cuando el CI está en verde ([ci.yml](.github/workflows/ci.yml)).
4. Un cambio visible para quien usa Fiado se anota en [CHANGELOG.md](CHANGELOG.md).

## Reportar fallas y proponer mejoras

Abre un [issue](https://github.com/Hugo510/fiado/issues/new/choose) con la plantilla de falla o la de mejora. Incluye los pasos para reproducir, con datos ficticios.

## Reportar vulnerabilidades

No abras un issue público. Sigue [SECURITY.md](SECURITY.md).
