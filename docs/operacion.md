# Despliegue y operación

Referencia de los comandos de despliegue, la puesta en marcha con pey, las cuentas de prueba, las métricas y la voz. La guía paso a paso para una cuenta nueva de AWS está en [despliegue.md](despliegue.md).

## Desplegar

Los pasos completos y en orden, de la cuenta nueva de AWS al borrado final,
están en [docs/despliegue.md](despliegue.md). Lo que sigue es el resumen.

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

### Desplegar la tienda de demostración

En esta entrega la variante solo se sintetiza (`npm run synth:demo` en `infra/`); no se ha desplegado. Cuando se despliegue:

```bash
cd infra
npx cdk deploy --all -c demoMode=true \
  -c webUrl=https://<sitio de la demostración> \
  -c demoPushAllowlist=<celulares autorizados, separados por comas> \
  -c demoDailyChargeLimit=200
```

- Son otros stacks (`FiadoDemoData`, `FiadoDemoAuth`, `FiadoDemoApi`, `FiadoDemoWeb`): otra tabla, otro grupo de usuarios y otro sitio. `storeId` y `storeName` se ignoran: el negocio es siempre `tienda-de-demostracion`.
- La lista de celulares se pasa al desplegar y nunca se escribe en el repositorio. Sin ella, toda solicitud al celular se rechaza con un mensaje.
- Los secretos se crean a mano bajo `/fiado/tienda-de-demostracion/`, igual que en el despliegue normal.
- Las cuentas de prueba se crean con un comando que pide las contraseñas por entrada estándar; no se pasan como argumento ni se guardan en ningún archivo:

  ```bash
  npm run demo:accounts -- --user-pool-id <id del grupo de usuarios de FiadoDemoAuth>
  ```

  Pide primero la de la dueña y después la del empleado (al menos 10 caracteres, con minúscula y número, distintas entre sí). Volver a correrlo las cambia.
- La demostración se restablece sola cada noche a las 3:00 (hora de la Ciudad de México) y la dueña puede restablecerla desde Cuenta.

### Datos de ejemplo para el jurado en la tienda real

Los datos de ejemplo son los de «Tienda El Girasol», todos ficticios: Chela
Robles, Beto Saldana, Tona Villarreal, Memo Arellano, Paty Ochoa y Lalo Quiroz,
con celulares `5500000101` a `5500000106`. La tienda de demostración nace con
ellos (y con pagos simulados). Para cargarlos en la tienda normal ya desplegada:

```bash
AWS_PROFILE=fiado npm run seed:jurado -- --user-pool-id <id del grupo de usuarios de FiadoAuth>
```

- Solo agrega: no borra ni cambia lo que ya hay. Un cliente cuyo celular ya
  existe se salta, así que correrlo dos veces no duplica nada.
- Escribe con el mismo dominio que la aplicación, directo en la tabla (la busca
  en el stack `FiadoData`; `--table-name` y `--store-id` la fijan a mano). No
  pasa por la API: así las notas llevan fechas pasadas y no hace falta la
  contraseña de la dueña. Lo sembrado queda a nombre de la dueña y del empleado
  que encuentre en el grupo de usuarios.
- No registra pagos ni llama a pey: en una tienda real un pago solo nace de un
  aviso de pey. Deja a Paty con una nota de $1.00 y avisa que a Beto le falta un
  abono de $1.00; al pagarlos con CoDi salen comprobantes de verdad.
- Chela queda con día de pago hoy y sale en «Hoy cobran», sin cobro automático:
  la siembra nunca lo autoriza a un cliente ficticio.
- A un celular del rango de la siembra (`55000001xx`) nunca sale una solicitud
  de cobro, por ningún camino: el servidor la rechaza con `EXAMPLE_PHONE` desde
  el mostrador, «Mandar el cobro ahora» y Mi cuenta, y el proceso del día de
  pago la deja en sus registros como `payday_seed_phone_blocked`. En la app el
  botón sigue ahí: explica que es un cliente de ejemplo y ofrece «Agregar
  cliente». El cobro con código y el link no cambian.
- Si boto3 falla con `MissingDependencyException … pip install "botocore[crt]"`
  (pasa con las credenciales de `aws login`), corre el mismo comando con
  credenciales temporales en el entorno: en PowerShell,
  `aws configure export-credentials --profile fiado --format powershell | Out-String | Invoke-Expression`
  y después `npm run seed:jurado …` sin `AWS_PROFILE`.

### Cuentas y prueba de humo en la tienda real

Tres comandos para comprobar la tienda desplegada con dinero de verdad (pagos
de un centavo que hace una persona con su banco). Ninguno borra nada y los tres
se pueden repetir.

```bash
AWS_PROFILE=fiado npm run cuentas:prod -- --user-pool-id <id del grupo de usuarios>
npm run humo:prod
npm run humo:jurado
```

- `cuentas:prod` crea o actualiza tres cuentas ficticias con la CLI de AWS:
  `prueba-humo@fiado.example` y `duena@jurado.fiado.example` (dueñas) y
  `empleado@jurado.fiado.example` (empleado). Las contraseñas se generan al azar
  y viven solo en `../fiado-secretos/cuentas.txt`, fuera del repositorio
  (`FIADO_CUENTAS` cambia la ruta). Si el archivo ya existe, se reutilizan. El
  comando nunca las imprime.
- `humo:prod` abre el sitio real (`FIADO_PROD_URL` lo cambia) en un navegador
  visible de 375 × 812 y recorre: inicio público y libreta, el cliente «Prueba
  Humo» con una nota de $0.01, cobro con código, comprobante sin sesión, el
  empleado, pago desde Mi cuenta, límite de crédito, y Corte, En la calle, Por
  revisar, modo mostrador y la Voz de Fiado. Se detiene dos veces con el código
  en grande y un aviso en la terminal («Escanea el QR y paga $0.01») y espera
  hasta 5 minutos a que la pantalla diga «Pagado» sola. Si un pago no llega, lo
  que sigue no corre.
- `humo:jurado` cobra con código, como la dueña del jurado, los dos pagos que
  la siembra deja pendientes: la nota de Paty y un abono de Beto
  (`JURADO_ABONO_BETO`, en pesos; con `JURADO_MINIMO_TEMPORAL=1` la dueña baja el abono mínimo a ese
  abono, crea el cobro y lo regresa antes de esperar el pago; sin esa variable no puede ser menor al abono mínimo del
  negocio). Quien ya tiene su comprobante se salta.
- Ningún cobro sale al celular de nadie: la prueba corta en el navegador
  cualquier petición de cobro con solicitud al celular.
- Cada corrida deja `e2e/humo/reporte.md` y `e2e/humo/capturas/` (no se suben
  al repositorio): qué pasó en cada paso, cuánto tardó cada aviso de pey, las
  capturas y los errores de consola. Para correr un solo paso:
  `npm run humo:prod -- -g " c\. "`.

### Alta de tiendas nuevas con su propia CLABE

Con el interruptor `selfServiceStores` cualquier persona registra su tienda en
`/registro/`: crea su cuenta (correo verificado con código y contraseña), da el
nombre de la tienda, el titular y la CLABE, y arranca con la libreta vacía.
**Nace apagado.** Se enciende al desplegar y se apaga volviendo a desplegar sin
el contexto, sin tocar código:

```bash
npm run deploy -- -c selfServiceStores=true   # encender (toca FiadoAuth, FiadoApi y FiadoWeb)
npm run deploy                                # apagar
```

Apagado, la plantilla es la de siempre: sin registro abierto en Cognito, sin la
ruta `POST /api/stores`, sin la función de cuentas ni su programador, y la
página de inicio no ofrece «Registrar mi tienda». Las tiendas que ya se dieron
de alta conservan sus datos en la tabla, pero nadie entra a ellas mientras esté
apagado.

Qué hace encendido:

- **Cognito** acepta registro propio con verificación por correo. Quien se
  registra nace sin grupo: no es dueña ni empleado de la tienda de la
  instalación y no ve nada hasta dar de alta la suya.
- **El negocio sale del token, nunca del cuerpo.** La API busca la tienda de
  quien llama (`USER#<sub>/STORE`) y trabaja solo en su partición
  (`STORE#<storeId>`). Las cuentas con grupo `owner` o `employee` siguen en la
  tienda de la instalación, igual que antes. Hay pruebas de que una dueña no
  lee ni escribe datos de otro negocio, tampoco con un enlace de Mi cuenta.
- **La CLABE no se guarda.** Se valida (18 dígitos y dígito de control), se
  manda a pey (`POST /bank-account`) y en `STORE#<storeId>/META` quedan solo el
  identificador de pey, los últimos 4 dígitos, el estado y las fechas. Tampoco
  llega a los registros.
- **Mientras la cuenta no esté `ACTIVE` la tienda fía pero no cobra**, con un
  aviso («Banxico la activa en hasta 5 días hábiles»). Una función que
  EventBridge Scheduler invoca cada 30 minutos le pregunta a pey
  (`GET /bank-account/{id}`) y guarda el estado; el navegador nunca le pregunta
  a pey. Un 404 de pey deja la cuenta con error.
- **Cada cobro lleva el `bankAccountId` de su tienda** y el aviso de pey se
  atiende en la tienda que dice su metadata (`storeId`); si no es una tienda
  conocida, va a «Por revisar» de la tienda de la instalación.
- Si pey rechaza el alta, la persona lee por qué: CLABE inválida (400), Fiado
  sin permiso para registrar cuentas (401 o 403), cuenta no encontrada (404) o
  pey sin responder (se puede reintentar).

Límites que conviene conocer:

- Todas las tiendas comparten la API key de pey y el webhook de la instalación.
- Una tienda dada de alta cobra con código y con solicitud al celular. No tiene
  link de pago: `POST /payment-link/create` no acepta cuenta destino y el dinero
  caería en la cuenta de la instalación.
- El aviso `bank.account.updated` de pey todavía no se procesa: el estado llega
  por la consulta programada.
- Una cuenta con error no se puede corregir desde la aplicación, y una tienda
  dada de alta aún no invita empleados.
- La demostración no admite el interruptor: el despliegue falla si se piden los dos.
- El registro con Cognito real y el alta contra pey real no se han probado: en
  local se prueban con Cognito simulado y con el simulador de pey.

En local el interruptor viene encendido (`SELF_SERVICE_STORES=1` en
`.env.local`) y el registro crea una cuenta ficticia en vez de mandar un correo.
El simulador deja las cuentas en trámite, como Banxico:

```bash
npm run bank -- active    # las cuentas en trámite quedan activas
npm run bank -- error     # quedan con error
npm run bank -- refresh   # solo corre la consulta programada
```

## Puesta en marcha con pey

Los secretos son parámetros cifrados (`SecureString`) de Parameter
Store, bajo `/fiado/<storeId>/` (`/fiado/main/` si no se cambia `storeId`). No
tienen costo. Se crean a mano y nunca pasan por el repositorio ni por CDK. El
orden importa, porque cada API key de pey admite un solo webhook y su secreto
se muestra una sola vez:

1. Crea la API key y la llave de enlaces, que es un valor al azar (en
   PowerShell, y sin dejar el valor en el historial, los comandos están en
   [docs/despliegue.md](despliegue.md)):
   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-api-key --value "<API key>"
   aws ssm put-parameter --type SecureString --name /fiado/main/link-signing-key --value "$(openssl rand -hex 32)"
   ```
2. Despliega (`npm run deploy`). Anota las salidas de `FiadoApi`.
3. Registra `PeyWebhookUrl` en [portal.pey.mx/developers](https://portal.pey.mx/developers):
   engrane de la API key, URL, "Crear Webhook".
4. Crea el parámetro con el secreto que muestra el portal:
   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-webhook-secret --value "<secreto>"
   ```

Para cambiar un valor, el mismo comando con `--overwrite`. Las funciones lo
leen al ejecutarse y lo guardan cinco minutos en memoria.

Mientras el parámetro del webhook no exista (o valga `PENDIENTE`), la ruta
responde 503 y no guarda nada.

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
una sola vez aunque el aviso se repita o se concilie después. Como ese QR no
pertenece a un cobro del fiado, lo acompaña una excepción `NO_ACTIVE_CHARGE`.

Configuración opcional por contexto de CDK (`npm run deploy -- -c clave=valor`):
`storeName` (nombre del negocio en la aplicación), `peyApiKeyId` (rechaza avisos
de otra llave), `webUrl` (dirección HTTPS del sitio; sin ella no hay link de pago, y con ella
sigue apagado hasta que el dueño lo encienda en Ajustes),
`storeTimezone` (zona horaria del negocio, `America/Mexico_City` si no se
indica) y `minPartialCents` (abono mínimo en centavos, 1000 si no se indica;
la dueña puede cambiarlo después en Ajustes).

**El despliegue real exige `webUrl`.** Con él, CORS acepta solo el origen del
sitio. Sin él, `cdk synth` pasa pero CORS queda abierto a cualquier origen y
CDK lo dice con una advertencia.

La Lambda pública (Mi cuenta) puede reservar ejecuciones simultáneas para no
competir con la API del negocio: `-c publicConcurrency=<n>`. Está apagado por
defecto (`DEFAULT_PUBLIC_CONCURRENCY` vale 0: sin el contexto, o con 0, no
reserva nada), porque AWS exige dejar un mínimo sin reservar en la cuenta y una
cuenta nueva puede traer una cuota de apenas 10: reservar ahí hace fallar el
primer despliegue. Las rutas `/public` tienen
además su propio límite en API Gateway, 10 por segundo con ráfaga de 20, común
a todos los clientes.

Nada en los stacks cobra por existir: no hay VPC ni NAT, ni concurrencia
aprovisionada, ni Secrets Manager, y los registros de todas las funciones se
guardan 7 días.

Cambiar la llave de enlaces (`link-signing-key`) anula todos los enlaces de Mi
cuenta y de comprobantes ya compartidos.

### La cuenta que recibe los cobros

`bankAccountId` es opcional en `POST /codi/qr` y `POST /codi/pn` de pey: si no
se manda, el pago va a la cuenta CoDi vinculada a la API key. Fiado lo omite
por defecto. El parámetro `/fiado/<storeId>/pey-bank-account-id` (en local,
`PEY_BANK_ACCOUNT_ID`) es opcional: si no existe, está vacío o vale
`PENDIENTE`, el cobro viaja sin `bankAccountId`; si no se puede leer por
permisos o por red, el cobro falla.

El identificador de la cuenta que muestra el portal de pey no sirve: la API
solo reconoce las cuentas registradas con esa API key por `POST /bank-account`
y responde 404 `BANK_ACCOUNT_NOT_FOUND` con cualquier otro. El parámetro solo
se llena con un `id` devuelto por esa llamada. Cada función registra una vez
por arranque cuál usa (`cuenta vinculada a la API key` o `bankAccountId
configurado`), sin el identificador.

### Métricas y alarmas

Las Lambdas publican métricas en CloudWatch, en el espacio `Fiado`, escritas en
el registro con formato EMF (Powertools); en local no se publica nada. Todas
llevan la dimensión `service` (`fiado-api`, `fiado-webhook`, `fiado-public`,
`fiado-payday`). Ninguna lleva datos de clientes.

| Métrica | Dimensión extra | Qué cuenta |
| --- | --- | --- |
| `PaymentSettled` | `origin` (`COUNTER`, `CUSTOMER`, `PAYDAY`) | Pagos saldados |
| `LatePaymentApplied` | | Pagos tardíos o adicionales que sí se aplicaron |
| `PaymentException` | `reason` | Pagos que fueron a «Por revisar» |
| `PaydayPushSent` y `PaydayPushFailed` | | Solicitudes del día de pago enviadas y fallidas |
| `ExceptionsOpenOverOneDay` | | Casos de «Por revisar» abiertos hace más de un día (cada 15 minutos) |
| `PublicResponse4xx` y `PublicResponse429` | | Respuestas de error de las rutas `/public` |
| `PeyLatency` (milisegundos) y `PeyError` | `operation` | Cada llamada a pey |
| `WebhookServerError` | | Respuestas 5xx del webhook |

Cinco alarmas avisan al tema de SNS `FiadoApi.AlarmTopicArn`: errores de la
Lambda del webhook, respuestas 5xx del webhook, errores del proceso del día de
pago, mensajes en su cola de fallos y casos sin resolver por más de un día.
**El tema se crea sin suscriptores**: para recibir los avisos hay que suscribir
un correo o un teléfono después del despliegue, por ejemplo
`aws sns subscribe --topic-arn <AlarmTopicArn> --protocol email --notification-endpoint <correo>`.
Sin datos, las alarmas no suenan: una tienda sin movimiento no es una falla.

### Voz de la bocina

La bocina tiene dos voces. La «Voz del teléfono» es la del navegador
(`speechSynthesis`). La «Voz de Fiado» son audios pregrabados con ElevenLabs:
124 clips cortos (avisos, números del 1 al 99, centenas, «mil», «pesos»,
«centavos»…) con los que la aplicación arma cada monto: «Recibiste ochenta y
cinco pesos con cincuenta centavos». El catálogo y la función que convierte
centavos en clips están en `web/src/lib/voz.ts`.

El interruptor son los propios audios: si `web/public/voz/fiado/manifest.json`
no existe o le falta un clip, la bocina usa la voz del teléfono como siempre y
Ajustes no ofrece elegir. Para apagar la Voz de Fiado sin tocar código basta
quitar esa carpeta del sitio; en un dispositivo, elegir «Voz del teléfono».

Los audios se generan una sola vez, en la máquina de quien tiene la llave:

```bash
# PowerShell: $env:ELEVENLABS_API_KEY = "..."   ·   bash: export ELEVENLABS_API_KEY=...
npm run voz -- --plan     # qué se grabaría y cuántos caracteres; no usa la red ni la llave
npm run voz               # sin ELEVENLABS_VOICE_ID: lista voces en español y deja 3 muestras
                          # en web/voz-muestras/ (git las ignora)
# PowerShell: $env:ELEVENLABS_VOICE_ID = "<id>"  ·   bash: export ELEVENLABS_VOICE_ID=<id>
npm run voz               # genera los clips que falten en web/public/voz/fiado/
npm run voz -- --rehacer n-1,con   # vuelve a grabar solo esos clips
```

El identificador de un clip y su archivo no siempre se llaman igual: Windows
reserva nombres como `con`, `prn`, `aux` o `nul` con cualquier extensión, así
que el clip `con` se guarda en `con_.mp3`. La aplicación baja cada audio por el
nombre que quedó en el manifiesto. Al terminar, el script comprueba que cada
archivo del manifiesto exista y pese más de 0 bytes, y falla si no.

Es idempotente: no vuelve a generar lo que ya existe, y al final dice el peso
total (meta: menos de 1.5 MB) y los créditos usados. La llave solo se lee de
`ELEVENLABS_API_KEY`: no va en `.env.example`, en el repositorio ni en los
registros. Los audios y el manifiesto sí se suben al repositorio.

El nombre del cliente no se puede pregrabar: con la Voz de Fiado no se dice, y
si el dispositivo tiene encendido «Decir el nombre del cliente» lo dice aparte
la voz del teléfono («De Chela»). Un pago por revisar suena con su tono y la
Voz de Fiado dice «Pago por revisar», sin monto ni nombre. El service worker
precarga el manifiesto y los audios al instalarse.
