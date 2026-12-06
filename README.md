# Fiado

Libreta de fiado con cobro CoDi para el Hackatón México 2026. La especificación
completa está en [docs/arquitectura.md](docs/arquitectura.md).

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `infra/` | AWS CDK en TypeScript. Cuatro stacks: `FiadoData`, `FiadoAuth`, `FiadoApi` y `FiadoWeb`. |
| `services/` | Lambdas en Python con arquitectura limpia: `domain`, `application`, `infrastructure` y `entrypoints`. |
| `web/` | Next.js con TypeScript, exportado como sitio estático. |
| `docs/` | Especificación y decisiones. |

## Requisitos

- Node.js 22 o posterior y npm.
- Python 3.13.
- AWS CLI con un perfil que apunte a la cuenta y región de destino.

## Verificar en local

```bash
# Servicios
cd services
python -m venv .venv
.venv/bin/pip install -e ".[dev]"      # en Windows: .venv\Scripts\pip
.venv/bin/pytest
.venv/bin/ruff check .

# Sitio web (genera web/out, que CDK sube al bucket)
cd ../web
npm ci
npm run lint
npm run build

# Infraestructura
cd ../infra
npm ci
npm run typecheck
npm test
npm run synth
```

## Desplegar

El sitio debe estar compilado (`npm run build` en `web/`) antes de sintetizar.
La cuenta y la región salen del perfil de AWS activo; no se escriben en el
repositorio.

```bash
cd infra
npx cdk bootstrap        # una sola vez por cuenta y región
npm run deploy           # cdk deploy --all
```

Al terminar, `FiadoWeb.SiteUrl` es la dirección HTTPS del sitio y
`FiadoApi.ApiUrl` la de la API. `GET <ApiUrl>/health` debe responder
`{"status": "ok", "service": "fiado"}`.

## Convenciones

- Commits con [Conventional Commits](https://www.conventionalcommits.org/).
- Los montos se manejan en centavos, como enteros.
- Nunca llaves, secretos ni datos personales reales en el código, las pruebas
  o los commits. Solo datos ficticios.
