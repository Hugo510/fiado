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

## Puesta en marcha con pey

CDK crea tres contenedores de secretos con el marcador `PENDIENTE`. Los valores
reales se cargan a mano y nunca pasan por el repositorio. El orden importa,
porque cada API key de pey admite un solo webhook y su secreto se muestra una
sola vez:

1. Despliega (`npm run deploy`). Anota las salidas de `FiadoApi`.
2. Carga la API key y la cuenta que recibe los cobros:
   ```bash
   aws secretsmanager put-secret-value --secret-id <PeyApiKeySecretArn> --secret-string "<API key>"
   aws secretsmanager put-secret-value --secret-id <PeyBankAccountIdSecretArn> --secret-string "<bankAccountId>"
   ```
3. Registra `PeyWebhookUrl` en [portal.pey.mx/developers](https://portal.pey.mx/developers):
   engrane de la API key, URL, "Crear Webhook".
4. Carga el secreto que muestra el portal:
   ```bash
   aws secretsmanager put-secret-value --secret-id <PeyWebhookSecretArn> --secret-string "<secreto>"
   ```

Mientras el secreto del webhook siga en `PENDIENTE`, la ruta responde 503 y no
guarda nada.

### Primera prueba real

No hay ambiente de pruebas en pey: cada QR es un cobro real. La Lambda
`PeyOpsFunctionName` existe solo para esta prueba y no tiene ruta HTTP.

```bash
# Crea un QR de un centavo, vigente 6 minutos, y guarda la imagen
aws lambda invoke --function-name <PeyOpsFunctionName> \
  --cli-binary-format raw-in-base64-out \
  --payload '{"action": "create_qr", "amountCents": 1}' qr.json

# Si el aviso no llega, concilia contra pey con el peyQrId de qr.json
aws lambda invoke --function-name <PeyOpsFunctionName> \
  --cli-binary-format raw-in-base64-out \
  --payload '{"action": "verify", "channel": "QR", "reference": "<peyQrId>"}' verify.json
```

El pago queda en la tabla como `PK = STORE#main`, `SK = PAY#<transactionId>`,
una sola vez aunque el aviso se repita o se concilie después.

## Convenciones

- Commits con [Conventional Commits](https://www.conventionalcommits.org/).
- Los montos se manejan en centavos, como enteros.
- Nunca llaves, secretos ni datos personales reales en el código, las pruebas
  o los commits. Solo datos ficticios.
