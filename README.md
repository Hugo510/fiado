# Fiado

Libreta de fiado con cobro CoDi para el Hackatón México 2026. La especificación
completa está en [docs/arquitectura.md](docs/arquitectura.md).

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `infra/` | AWS CDK en TypeScript. Cuatro stacks: `FiadoData`, `FiadoAuth`, `FiadoApi` y `FiadoWeb`. |
| `services/` | Lambdas en Python con arquitectura limpia: `domain`, `application`, `infrastructure` y `entrypoints`. En `services/local/` están las herramientas de desarrollo, que no se empaquetan. |
| `web/` | Next.js con TypeScript, exportado como sitio estático. |
| `docs/` | Especificación y decisiones. |
| `scripts/` | Comandos del entorno local. |

## Requisitos

- Node.js 22 o posterior y npm.
- Python 3.13.
- Docker, para DynamoDB Local.
- AWS CLI con un perfil de la cuenta de destino. Solo hace falta para desplegar.

## Desarrollo local

El desarrollo ocurre en local y AWS queda para el final. En local corren los
mismos handlers de Lambda, contra DynamoDB Local y, por defecto, un simulador
de pey. No hace falta cuenta de AWS ni de pey.

### Preparación, una sola vez

```bash
cd services && python -m venv .venv
.venv/bin/pip install -e ".[dev]"        # en Windows: .venv\Scripts\pip install -e ".[dev]"
cd ../web && npm ci
cd ../infra && npm ci
```

### Un solo comando

```bash
npm run dev
```

Desde la raíz, ese comando:

1. Crea `.env.local` a partir de `.env.example` si no existe. Git lo ignora.
2. Levanta DynamoDB Local con Docker y crea la tabla `fiado-local` con las
   mismas llaves, GSI1, GSI2 y TTL que `infra/lib/data-stack.ts`.
3. Escribe `web/public/config.json` apuntando a la API local.
4. Arranca la API en `http://localhost:8787` y la web en `http://localhost:3000`.

`Ctrl+C` detiene la API y la web. `npm run dev:down` apaga DynamoDB Local, que
guarda en memoria: al apagarlo se pierden los datos. Por eso, cuando
`npm run dev` encuentra la base vacía y crea la tabla, también borra el estado
del simulador de pey (`.local/pey-simulator.json`), para que no queden cobros
sin contraparte. Si la tabla ya existía, el simulador se conserva.
`npm run dev:api` arranca sin la web.

### Qué cambia entre local y AWS

Los handlers no saben dónde corren. Lo que cambia son los adaptadores, que elige
`services/src/fiado/entrypoints/bootstrap.py` según la configuración:

| Pieza | En AWS | En local |
| --- | --- | --- |
| HTTP | API Gateway | `services/local/fiado_local/server.py`, con las rutas de `services/local/routes.json` |
| Identidad | Cognito, validado por API Gateway | Dos usuarios ficticios: `Bearer dev-owner` y `Bearer dev-employee` |
| Datos | DynamoDB | DynamoDB Local, vía `AWS_ENDPOINT_URL_DYNAMODB` |
| Secretos | Secrets Manager | `.env.local` |
| Pagos | pey real | Simulador, o pey real |

La identidad de desarrollo y el servidor local se niegan a arrancar si
`FIADO_ENV` no es `local`, si corren dentro de Lambda o si DynamoDB no apunta a
`localhost`. Los modos de pago locales tampoco arrancan dentro de Lambda. Dos
pruebas de `infra/` fallan si la tabla o las rutas locales dejan de coincidir
con CDK.

### Modos de pago

Se eligen con `FIADO_PAYMENTS_MODE` en `.env.local`:

| Modo | pey | Secretos | Uso |
| --- | --- | --- | --- |
| `simulator` | Simulador, sin red ni dinero | `.env.local` | Desarrollo diario. Es el valor por defecto en local. |
| `pey` | API real de pey | `.env.local` | Probar contra pey desde tu equipo. Cada cobro es real. |
| `aws` | API real de pey | Secrets Manager | El despliegue. Es el valor por defecto fuera de local. |

### Simulador de pey y webhooks firmados

El simulador responde como `POST /codi/qr`, `/codi/pn` y `/payment-link/create`
con identificadores ficticios, y contesta las consultas de conciliación. El
emisor hace que un cobro "se pague" y envía el aviso firmado con Standard
Webhooks y el secreto de prueba. La verificación de firma nunca se desactiva.

```bash
npm run emit -- normal                    # pago de un QR nuevo
npm run emit -- normal --event pn         # qr | pn | link | bank
npm run emit -- normal --reference <id>   # paga un cobro ya creado
npm run emit -- duplicate                 # mismo webhook-id dos veces
npm run emit -- second-payment            # dos pagos del mismo QR
npm run emit -- wrong-amount              # monto distinto al del cobro
npm run emit -- unknown-charge            # cobro que no existe
npm run emit -- foreign-api-key           # apiKeyId de otra llave
npm run emit -- foreign-store             # metadata con otro storeId: se guarda bajo STORE_ID y abre excepción
npm run emit -- malformed                 # firmado pero sin codiQrId: responde 200 y abre excepción
npm run emit -- invalid-signature         # firmado con otro secreto: responde 401
```

Un evento con firma válida que no se puede interpretar responde 200, porque
reintentarlo no lo arreglaría: se guarda la entrega y se abre una excepción con
el motivo (sin el cuerpo del aviso). Las excepciones viven en la tabla bajo
`PK = STORE#<STORE_ID>` y `SK` que empieza con `EXC#`.

Para crear un cobro y conciliarlo, igual que con `aws lambda invoke`:

```bash
npm run invoke -- pey_ops '{"action": "create_qr", "amountCents": 250}'
npm run invoke -- pey_ops '{"action": "verify", "channel": "QR", "reference": "<peyQrId>"}'
```

En PowerShell las comillas del JSON se escapan distinto: usa
`'{\"action\": \"create_qr\"}'` o corre el comando desde Git Bash.

### pey real desde local

1. En `.env.local` pon `FIADO_PAYMENTS_MODE=pey` y llena `PEY_API_KEY` y
   `PEY_BANK_ACCOUNT_ID`. Esos valores nunca van en el repositorio.
2. Crea el cobro con `npm run invoke -- pey_ops '{"action": "create_qr", "amountCents": 1}'`
   y págalo desde la app del banco.
3. Confirma el pago con la conciliación, que consulta `GET /transaction/...` y
   no necesita dirección pública:
   `npm run invoke -- pey_ops '{"action": "verify", "channel": "QR", "reference": "<peyQrId>"}'`

Para probar además el webhook real hace falta una dirección pública temporal.
Cada API key de pey admite un solo webhook, así que hazlo con una API key de
pruebas y deshazlo al terminar:

1. Abre un túnel efímero hacia la API local, por ejemplo
   `cloudflared tunnel --url http://localhost:8787` o `ngrok http 8787`. Ambos
   dan una URL HTTPS que deja de existir al cerrar el proceso.
2. Registra `<URL del túnel>/webhooks/pey` en
   [portal.pey.mx/developers](https://portal.pey.mx/developers) y copia el
   secreto, que se muestra una sola vez, a `PEY_WEBHOOK_SECRET` en `.env.local`.
   Reinicia `npm run dev`.
3. Crea y paga un cobro. El aviso llega por el túnel y pasa por la misma
   verificación de firma.
4. Al terminar: cierra el túnel, elimina el webhook en el portal y borra el
   secreto de `.env.local`. Así no queda ninguna dirección registrada que
   apunte a tu equipo.

### PWA

La web es una PWA instalable. El manifiesto es `web/src/app/manifest.ts` y el
service worker es `web/public/sw.js`, escrito a mano. Guarda solo la interfaz:
nunca intercepta la API, ni peticiones que no sean GET, ni `config.json`. Sin
conexión la aplicación abre y muestra un aviso, pero no deja anotar fiados ni
cobrar.

El service worker solo se registra en la compilación de producción. Para
probarlo en local con la API local en marcha:

```bash
cd web && npm run build && npx serve out
```

## Verificar

Es lo mismo que corre el CI en cada PR (`.github/workflows/ci.yml`).

```bash
# Servicios. Las pruebas de integración y de punta a punta usan DynamoDB Local;
# si no está en marcha se saltan y pytest lo indica.
docker compose up -d
npm run test:services

# Sitio web (genera web/out, que CDK sube al bucket)
cd web
npm run lint
npm test
npm run build

# Infraestructura
cd ../infra
npm run typecheck
npm test
npm run synth
```

`npm run synth` construye además la capa de dependencias de las Lambdas con
`pip` para Linux ARM64, sin Docker. Las versiones están en
`services/layer/requirements.txt`.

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

#### Formato del secreto del webhook

pey no documenta el formato del secreto. El código no lo adivina:

- Si empieza con `whsec_`, lo interpreta la librería de Standard Webhooks.
- Si no trae prefijo, decide la configuración `PEY_WEBHOOK_SECRET_FORMAT`:
  `base64` (valor por defecto, lo que marca el estándar) o `text` (el valor tal
  cual).

En AWS se cambia con el contexto de CDK y un nuevo despliegue:
`npm run deploy -- -c peyWebhookSecretFormat=text`. En local, en `.env.local`.

Si la firma falla, el registro `pey_webhook_invalid_signature` dice el motivo
(encabezados, antigüedad o firma) y cómo se leyó el secreto, nunca su valor. Un
secreto sin prefijo que no es base64 con el formato `base64` responde 503 y el
registro `webhook_secret_not_configured` indica cambiar a `text`.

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
