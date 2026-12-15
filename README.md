# Fiado

![Fiado: la libreta de fiado de la tienda, con cobro CoDi](docs/marca/fiado-encabezado-1500x500.png)

Libreta de fiado con cobro CoDi para el Hackatón México 2026. La especificación
completa está en [docs/arquitectura.md](docs/arquitectura.md).

## Para el jurado

- **Sitio:** <https://d13kt09jtd9l2z.cloudfront.net> (pensado para el celular; también funciona en computadora).
- **Cuentas:** `duena@jurado.fiado.example` (dueña) y `empleado@jurado.fiado.example` (empleado). Las contraseñas están en el campo de instrucciones del portal del hackatón.
- **Aviso:** los pagos son reales y llegan a la cuenta de la tienda. Por eso el recorrido usa **$0.01** en cada pago. Los clientes de ejemplo («Tienda El Girasol») tienen números ficticios y no reciben solicitudes al celular: el servidor las rechaza.

### Recorrido de unos 10 minutos

1. **Entrar** como dueña. La libreta muestra a los seis clientes de ejemplo.
2. **Agregarte como cliente** con tu nombre y tu propio celular (el de tu banca con CoDi).
3. **Anotar con centavos:** anótate un fiado de $0.01.
4. **Cobrar con QR:** elige cobrar con código y escanéalo con la app de tu banco. La pantalla pasa a «Pagado» sola, cuando llega el aviso de pey.
5. **Comprobante:** ábrelo y abre su enlace en una ventana privada. Sin sesión dice «Válido. Este pago sí se recibió.»
6. **Mi cuenta:** anota otro $0.01, comparte la cuenta del cliente (enlace o WhatsApp), ábrela sin sesión y paga desde ahí.
7. **Solicitud al celular:** anota otro $0.01 y manda el cobro a tu celular. Te llega la solicitud en la app de tu banco; acéptala.
8. **Link de pago:** anota otro $0.01 y cobra con link (se enciende en Ajustes del negocio si no aparece). Ábrelo y paga.
9. **Empleado:** cierra sesión y entra con la cuenta de empleado. Puede anotar y cobrar, pero no ve Corte, En la calle ni Ajustes del negocio, y del celular solo ve los últimos cuatro dígitos.
10. **Dueña otra vez:** revisa **Corte** (lo cobrado hoy), **En la calle** (lo que se debe), **Por revisar** (pagos que no cuadraron) y el **modo mostrador** desde Ajustes, con la «Voz de Fiado» que anuncia cada pago.
11. **Límite de crédito:** ponte un límite de $1.00 e intenta anotar $2.00. Dice «Pasa el límite» y no anota nada.

### Cómo usamos el API de pey

| Qué | Llamada | Dónde |
| --- | --- | --- |
| Cobro con código QR | `POST /codi/qr` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py) |
| Solicitud de cobro al celular | `POST /codi/pn` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py) |
| Link de pago | `POST /payment-link/create` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py), [charges.py](services/src/fiado/application/charges.py) |
| Aviso de pago | Webhook firmado con Standard Webhooks; la firma nunca se desactiva | [webhook_verifier.py](services/src/fiado/infrastructure/webhook_verifier.py), [webhook.py](services/src/fiado/entrypoints/webhook.py) |
| Aplicar el pago una sola vez | Idempotencia por `webhook-id` y por `transactionId`, en una transacción de DynamoDB | [record_payments.py](services/src/fiado/application/record_payments.py), [dynamodb_payment_inbox.py](services/src/fiado/infrastructure/dynamodb_payment_inbox.py) |
| Conciliar si el aviso no llega | `GET /transaction/...`, con el mismo caso de uso que el webhook | [verify_payment.py](services/src/fiado/application/verify_payment.py) |

### Dónde ver cada criterio

| Criterio (peso) | Segundo del video | Qué se ve | Código |
| --- | --- | --- | --- |
| Uso de CoDi y API de pey (30 %) | m:ss | QR, solicitud al celular y link de pago; la pantalla dice «Pagado» sola al llegar el webhook | [pey_client.py](services/src/fiado/infrastructure/pey_client.py), [receive_pey_webhook.py](services/src/fiado/application/receive_pey_webhook.py), [charges.py](services/src/fiado/application/charges.py) |
| Impacto (25 %) | m:ss | La libreta de fiado de la tienda, el cliente que paga desde «Mi cuenta», día de pago y límite de crédito | [customers.py](services/src/fiado/application/customers.py), [public_account.py](services/src/fiado/application/public_account.py), [paydays.py](services/src/fiado/application/paydays.py) |
| Ejecución técnica (15 %) | m:ss | Pago aplicado una vez, bandeja «Por revisar» para lo que no cuadra, pruebas y CI | [settlement.py](services/src/fiado/domain/settlement.py), [test_settlement.py](services/tests/test_settlement.py), [infra/lib/](infra/lib/), [ci.yml](.github/workflows/ci.yml) |
| Experiencia y diseño (15 %) | m:ss | Móvil primero, PWA, modo oscuro, captura de montos con centavos y Voz de Fiado en el mostrador | [web/src/features/](web/src/features/), [vozFiado.ts](web/src/features/mostrador/vozFiado.ts), [tokens.css](web/src/app/tokens.css) |
| Originalidad (15 %) | m:ss | Fiado de dos lados: comprobante verificable sin sesión, notas en duda y mostrador que habla | [receipts.py](services/src/fiado/application/receipts.py), [disputes.py](services/src/fiado/application/disputes.py), [fiado-de-dos-lados.md](docs/fiado-de-dos-lados.md) |

### Prueba de humo en producción (15 de diciembre de 2026)

Recorrido automatizado con Playwright sobre el sitio real, a 375 × 812, con pagos de $0.01 hechos por una persona desde su banco ([humo-prod.spec.ts](e2e/humo/humo-prod.spec.ts)). Resultado: **8 de 8 pasos pasaron**, sin errores de consola.

| Paso | Qué se comprobó | Resultado |
| --- | --- | --- |
| a | Inicio público, entrar y libreta | Pasó |
| b | Cliente nuevo y nota de $0.01 | Pasó |
| c | Cobro con código y aviso de pey | Pasó |
| d | Comprobante válido sin sesión | Pasó |
| e | Pago de $0.01 desde Mi cuenta | Pasó |
| f | Límite de crédito: «Pasa el límite» | Pasó |
| g | Empleado con permisos reducidos | Pasó |
| h | Corte, En la calle, Por revisar, mostrador y Voz de Fiado | Pasó |

Los avisos de pey llegaron entre **1 y 5 s** después de la hora de pago que reporta pey (cuatro pagos medidos: 5, 2, 3 y 1 s). Fuente: el reporte que genera la propia prueba, que no se sube al repositorio.

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `infra/` | AWS CDK en TypeScript. Cuatro stacks: `FiadoData`, `FiadoAuth`, `FiadoApi` y `FiadoWeb`. |
| `services/` | Lambdas en Python con arquitectura limpia: `domain`, `application`, `infrastructure` y `entrypoints`. En `services/local/` están las herramientas de desarrollo, que no se empaquetan. |
| `web/` | Next.js con TypeScript, exportado como sitio estático. |
| `e2e/` | Recorridos de punta a punta con Playwright y dos navegadores, contra el entorno local. |
| `docs/` | Especificación y decisiones. «Fiado de dos lados» (Mi cuenta, abonos, día de pago, comprobantes) está en `docs/fiado-de-dos-lados.md`. |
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

### Tienda de demostración en local

```bash
npm run dev:demo      # API en :8788, web en :3100, tabla fiado-demo-local, DEMO_MODE activo
npm run demo:reset    # la deja recién sembrada (lo mismo que el botón de la dueña)
npm run test:e2e:demo # el recorrido del jurado, de punta a punta
```

Es un segundo entorno que puede correr junto al normal: genera `.env.demo.local` a partir de `.env.local` con lo que lo distingue (`DEMO_MODE=1`, el negocio `tienda-de-demostracion`, su tabla, sus puertos, su simulador y su reloj) y arranca recién sembrado. `DEMO_MODE` no va en `.env.local`. Para probar la solicitud al celular, pon en `.env.local` `DEMO_PUSH_ALLOWLIST=5555550101` (celulares de 10 dígitos separados por comas; vacía, ninguna sale) y, si quieres, `DEMO_DAILY_CHARGE_LIMIT`.

Se entra con las dos identidades de desarrollo; no hay contraseñas. Lo que cambia frente a la tienda normal está en [docs/arquitectura.md](docs/arquitectura.md#tienda-de-demostración).

### Qué cambia entre local y AWS

Los handlers no saben dónde corren. Lo que cambia son los adaptadores, que elige
`services/src/fiado/entrypoints/bootstrap.py` según la configuración:

| Pieza | En AWS | En local |
| --- | --- | --- |
| HTTP | API Gateway | `services/local/fiado_local/server.py`, con las rutas de `services/local/routes.json` |
| Identidad | Cognito, validado por API Gateway | Dos usuarios ficticios: `Bearer dev-owner` y `Bearer dev-employee` |
| Datos | DynamoDB | DynamoDB Local, vía `AWS_ENDPOINT_URL_DYNAMODB` |
| Secretos | Parameter Store (parámetros cifrados) | `.env.local` |
| Llave de enlaces | Parámetro cifrado con un valor al azar; nadie necesita leerlo | `LINK_SIGNING_KEY` en `.env.local` (valor ficticio en `.env.example`) |
| Pagos | pey real | Simulador, o pey real |
| Reloj | El del sistema | El del sistema más el desfase de `FIADO_SIMULATED_CLOCK` (`.local/reloj.json`), que mueve `npm run payday -- --at …` |
| Día de pago | EventBridge Scheduler invoca su Lambda cada 15 minutos | `npm run payday`, a mano |

La identidad de desarrollo y el servidor local se niegan a arrancar si
`FIADO_ENV` no es `local`, si corren dentro de Lambda o si DynamoDB no apunta a
`localhost`. Los modos de pago locales y el reloj simulado tampoco arrancan
dentro de Lambda. Dos
pruebas de `infra/` fallan si la tabla o las rutas locales dejan de coincidir
con CDK.

### Modos de pago

Se eligen con `FIADO_PAYMENTS_MODE` en `.env.local`:

| Modo | pey | Secretos | Uso |
| --- | --- | --- | --- |
| `simulator` | Simulador, sin red ni dinero | `.env.local` | Desarrollo diario. Es el valor por defecto en local. |
| `pey` | API real de pey | `.env.local` | Probar contra pey desde tu equipo. Cada cobro es real. |
| `aws` | API real de pey | Parameter Store | El despliegue. Es el valor por defecto fuera de local. |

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
npm run emit -- late-payment --charge <id>  # paga un cobro que ya venció o se canceló
npm run emit -- wrong-amount              # monto distinto al del cobro
npm run emit -- unknown-charge            # cobro que no existe
npm run emit -- foreign-api-key           # apiKeyId de otra llave
npm run emit -- foreign-store             # metadata con otro storeId: se guarda bajo STORE_ID y abre excepción
npm run emit -- malformed                 # firmado pero sin codiQrId: responde 200 y abre excepción
npm run emit -- invalid-signature         # firmado con otro secreto: responde 401
npm run emit -- push-rejected             # no envía nada: la siguiente solicitud al celular falla
npm run emit -- rate-limited --times 2    # no envía nada: las siguientes 2 llamadas a pey dan 429
```

Para reproducir un caso sobre un cobro creado desde la aplicación, pasa su id
(el que aparece en la dirección de la pantalla de cobro, `/cobro/?id=<id>`):

```bash
npm run emit -- normal --charge <id>            # el cliente paga: la pantalla pasa a "¡Pagado!"
npm run emit -- second-payment --charge <id>    # paga dos veces el mismo cobro
npm run emit -- wrong-amount --charge <id>      # paga un peso de más
npm run emit -- late-payment --charge <id>      # el pago llega con el cobro vencido o cancelado
```

`late-payment` se niega si el cobro sigue pendiente: primero cancélalo o deja
que venza.

Un evento con firma válida que no se puede interpretar responde 200, porque
reintentarlo no lo arreglaría: se guarda la entrega y se abre una excepción con
el motivo (sin el cuerpo del aviso). Las excepciones viven en la tabla bajo
`PK = STORE#<STORE_ID>` y `SK` que empieza con `EXC#`.

### Pantallas de la app

La web es móvil primero y aplica la identidad de bloques de Fiado: fondo
blanco, bordes gruesos, piezas con canto que se hunden al tocarlas y un solo
tema, claro. Los valores viven en `web/src/app/tokens.css`, copia literal del
paquete de marca, y las piezas compartidas (botones, fila de cliente, teclado
de montos, tarjeta del código) en `web/src/components/ui/`. La fuente es Nunito
700, 800 y 900, en `web/public/fonts/` y declarada con `@font-face`. Para que las imágenes al
compartir lleven dirección completa, define `NEXT_PUBLIC_SITE_URL` al compilar.

La disposición se adapta al tamaño de la pantalla con tres variantes definidas
en `web/src/app/globals.css`:

| Variante | Cuándo aplica | Qué cambia |
| --- | --- | --- |
| (base) | Teléfono en vertical | Una columna, pestañas abajo, hojas a pantalla completa |
| `amplio` | 768 px de ancho o más (tableta) | Contenido más ancho; las hojas son una ventana centrada |
| `escritorio` | 1024 px de ancho o más | Menú lateral con el logo; la libreta va en dos columnas |
| `apaisado` | Teléfono acostado (alto de 540 px o menos) | Riel de navegación a la izquierda; Anotar fiado y Cobrar en dos columnas |

| Ruta | Pantalla | Quién |
| --- | --- | --- |
| `/entrar/` | Inicio de sesión. En local se elige entre dos usuarios ficticios; en AWS pide correo y contraseña de Cognito | Público |
| `/` | Libreta: clientes, búsqueda y filtros. Arriba, «Hoy cobran»: a quién le toca pagar hoy, qué pasó con su cobro y las acciones (mandar el cobro ahora, cobrar aquí con código, compartir recordatorio) | Dueño y empleado |
| `/cliente/?id=` | Cuenta del cliente: anotar fiado, cobrar todo o «Solo una parte», ver lo que está en cobro y fijar su día de pago | Dueño y empleado; solo el dueño cancela notas y perdona el resto |
| `/cobro/?id=` | Cobro en curso: QR, solicitud al celular o link, «Cancelar este cobro» y el resultado | Dueño y empleado |
| `/comprobante/?id=` | Comprobante de un pago, consultado en vivo: folio, fecha, monto, a qué notas se aplicó y cuánto quedó debiendo | Dueño y empleado |
| `/mi-cuenta/#t=<token>` | Mi cuenta: lo que el cliente ve con su enlace (saldo, notas abiertas, cobros en curso, sus últimos 20 pagos y cada comprobante). Ahí elige su día de pago y enciende o apaga el cobro a su celular | Sin sesión: quien tenga el enlace |
| `/comprobante/#r=<token>` | Comprobación pública de un comprobante: «Válido» con lo mínimo o «Puede ser falso» | Sin sesión: quien tenga el enlace o el código |
| `/tablero/` | «Fiado en la calle»: total, antigüedad, quién debe más, la semana, cómo cobró, lo que se cerró con CoDi y por fuera, y quién anotó y cobró | Solo dueño |
| `/corte/` | Corte del día: cobrado (con su desglose por origen y cuántos fueron abonos), fiado, por cobrar, y «Buscar comprobante» por folio | Solo dueño |
| `/excepciones/` | Bandeja "Por revisar": pagos que no saldaron ninguna nota. Se cierran con una nota | Solo dueño |
| `/mostrador/` | Modo mostrador: pantalla sin navegación para dejar el teléfono junto a la caja. El último pago en grande, los cinco anteriores y el estado de la bocina; sin saldos, totales ni notas en duda. Mantiene la pantalla encendida si el navegador lo permite | Dueño y empleado |
| `/cuenta/` | Sesión y bocina de cobros de este dispositivo (voz, campanita o silencio; «Voz de Fiado» pregrabada o «Voz del teléfono» cuando los audios están; decir el nombre o solo el monto; «Probar la bocina»). El dueño ve además los Ajustes del negocio: Mi cuenta encendida o apagada, el link de pago al cobrar (apagado por defecto), el abono mínimo y las horas del cobro automático del día de pago | Dueño y empleado |

En la tienda de demostración todas las pantallas llevan arriba la franja
«Tienda de demostración. Los datos son ficticios.», la libreta muestra el
recorrido de cinco pasos, las pantallas de cobro ofrecen «Simular que el
cliente pagó» y Cuenta le da a la dueña «Restablecer la demostración». Nada de
eso existe sin `DEMO_MODE`: la web lo sabe porque se lo dice el servidor
(`/health` y `GET /api/me`), no por una variable de compilación.

En el buscador de la libreta también se puede anotar de prisa: al escribir a
quién, cuánto y qué («chela 45 pan») aparece un botón que anota ese fiado con
un toque. No usa IA ni rutas nuevas: llama al mismo `POST /api/debts`.

El empleado ve el saldo y lo disponible de cada cliente, pero no sumas de
varios clientes (corte, total «Por cobrar»); la API tampoco se las envía.
Con la sesión abierta, cualquier pantalla muestra el aviso de mostrador cuando
entra un pago. El inicio de sesión con Cognito se probará al desplegar; en
local se usa la identidad de desarrollo.

### API del fiado

Todas las rutas bajo `/api` exigen usuario. En local son `Bearer dev-owner`
(dueña) y `Bearer dev-employee` (empleado). Los montos viajan en centavos.

| Ruta | Qué hace | Rol |
| --- | --- | --- |
| `GET /api/me` | Usuario, rol y negocio | Ambos |
| `GET /api/customers` | Clientes, primero quien debe | Ambos. El empleado no recibe el celular completo. |
| `POST /api/customers` | Alta con `name`, `phone` y `consent: true` | Ambos |
| `GET /api/customers/{id}/debts` | Deudas del cliente | Ambos. El empleado ve lo que se debe y lo pagado en las últimas 24 horas. |
| `POST /api/debts` | Anota un fiado: `customerId`, `concept`, `amountCents` | Ambos |
| `POST /api/debts/{id}/cancel` | Cancela una deuda abierta, sin pagos ni apartado | Dueño |
| `POST /api/debts/{id}/forgive` | Perdona el resto de una nota con pago parcial | Dueño |
| `POST /api/debts/{id}/settle-outside` | «Se pagó por fuera»: cierra lo que falta sin que sea un pago. No genera comprobante ni cuenta como cobrado; guarda quién y cuándo | Ambos |
| `GET /api/disputes` | Notas en duda con su cliente. Lee solo a los clientes que tienen alguna | Ambos |
| `POST /api/debts/{id}/dispute/resolve` | Resuelve una nota en duda con `resolution`: `KEPT` (sí es suya) o `SETTLED_OUTSIDE`, cualquiera; `CANCELLED` o `FORGIVEN`, solo el dueño | Ambos |
| `POST /api/charges` | Cobra con `debtIds` (todo lo disponible de esas notas) o con `customerId` y `amountCents` (abono), más `channel` (`QR`, `PUSH` o `LINK`) | Ambos |
| `POST /api/charges/{id}/cancel` | Cancela un cobro pendiente y suelta lo apartado | Ambos |
| `GET /api/charges/{id}` | Estado del cobro. Lo marca vencido si ya pasó su vigencia. | Ambos |
| `POST /api/charges/{id}/verify` | "Verificar pago": pregunta a pey y registra igual que el webhook | Ambos |
| `GET /api/customers/{id}/receipts?cursor=` | Comprobantes del cliente, del más reciente al más viejo, de 20 en 20 (`nextCursor`) | Ambos |
| `GET /api/receipts/{id}` | Un comprobante | Ambos |
| `GET /api/receipts?folio=` | Busca un comprobante por su folio (`F-XXXX-XXXX`; acepta minúsculas y sin guiones). Si no existe responde 404 `RECEIPT_NOT_FOUND` | Ambos |
| `GET /api/customers/{id}/link` | El enlace de Mi cuenta del cliente, para compartirlo. Pedirlo cuenta como compartirlo y revive uno caducado | Ambos |
| `POST /api/customers/{id}/link/rotate` | Anula el enlace (el anterior deja de servir al instante) y devuelve uno nuevo | Ambos |
| `PUT /api/customers/{id}/link` | `{"enabled": true \| false}`: activa o desactiva el enlace sin cambiarlo | Ambos |
| `PUT /api/customers/{id}/payday` | Fija el día de pago: `frequency` (`WEEKLY`, `BIWEEKLY`, `MONTHLY`), `day` (1 a 7, 1 a 28 o `"LAST"`), `autoPush` y, para encenderlo, `consentConfirmed: true`. `frequency: null` lo quita | Ambos |
| `POST /api/customers/{id}/payday/push` | «Mandar el cobro ahora» a quien le toca hoy. No cuenta como intento automático | Ambos |
| `GET /api/paydays/today` | «Hoy cobran»: clientes de hoy con saldo y su estado | Ambos |
| `GET` y `PUT /api/settings` | Ajustes del negocio: `publicAccountEnabled`, `paymentLinkEnabled` (apagado por defecto), `minPartialCents`, `paydayHour` y `paydayRetryHour` (8 a 20, la segunda después de la primera) | Dueño |
| `GET /api/summary?date=` | Corte del día: lee solo los comprobantes, notas y excepciones de ese día, por rango de llave | Dueño |
| `GET /api/dashboard` | «Fiado en la calle»: total, antigüedad, quién debe más, la semana, cómo cobró, quién anotó y cobró, notas en duda y lo que se cerró con CoDi y por fuera. No lee las notas del negocio | Dueño |
| `GET /api/events?since=` | Avisos para el mostrador: pagos (`partial` si fue abono), notas en duda y casos «Por revisar». Trae `now`, la hora del servidor. Sin `since` devuelve solo el cursor de arranque. | Ambos |

Solo en la tienda de demostración (con `DEMO_MODE`; sin él responden 404 porque
ni la ruta ni el módulo existen):

| Ruta | Qué hace | Rol |
| --- | --- | --- |
| `POST /api/charges/{id}/simulate-payment` | Paga un cobro pendiente sin pey ni dinero. Baja las notas y deja un comprobante con origen `DEMO`, marcado «De demostración» | Ambos |
| `POST /public/charges/{id}/simulate` | Lo mismo desde Mi cuenta. Exige el enlace firmado del cliente, que el cobro sea suyo y el mismo límite que consultar un cobro | Sin sesión: quien tenga el enlace |
| `POST /api/demo/reset` | Borra el negocio de demostración y lo vuelve a sembrar. Exige `{"storeId": "tienda-de-demostracion"}`; con otro negocio responde 400 `DEMO_STORE_REQUIRED` | Dueño |

En la demostración, `POST /api/charges` con `PUSH` a un celular fuera de
`DEMO_PUSH_ALLOWLIST` responde 409 `DEMO_PUSH_NOT_ALLOWED`, y pasado el tope de
cobros del día (`DEMO_DAILY_CHARGE_LIMIT`, 200 por defecto) responde 429
`DEMO_DAILY_LIMIT`.

```bash
API=http://localhost:8787
curl -s -X POST $API/api/customers -H "authorization: Bearer dev-employee" \
  -H "content-type: application/json" \
  -d '{"name": "Chela Robles", "phone": "5500000101", "consent": true}'
curl -s -X POST $API/api/debts -H "authorization: Bearer dev-employee" \
  -H "content-type: application/json" \
  -d '{"customerId": "<id>", "concept": "Refrescos", "amountCents": 4550}'
curl -s -X POST $API/api/charges -H "authorization: Bearer dev-employee" \
  -H "content-type: application/json" -H "idempotency-key: toque-0001" \
  -d '{"debtIds": ["<id de la deuda>"], "channel": "QR"}'
```

Reglas que cumple el servidor:

- Un cobro aparta una cantidad sobre notas concretas de un solo cliente (hasta
  20), primero la más vieja. Lo apartado no entra en otro cobro. Se aparta
  antes de llamar a pey; si pey falla, el cobro queda `CANCELLED` y lo apartado
  se suelta. Lo mismo pasa al vencer o al cancelarlo.
- Un abono va de `MIN_PARTIAL_CENTS` ($10.00 por defecto) a lo disponible del
  cliente. Cobrar todo lo disponible no tiene mínimo.
- Cada escritura que mueve saldos es una sola transacción de DynamoDB con
  condiciones y hasta 3 intentos. `npm run check:saldos` comprueba que los
  saldos cuadran; las pruebas de integración lo corren al terminar cada caso.
- `idempotency-key` (8 a 64 caracteres, letras, dígitos, `-` y `_`) hace que un
  doble toque devuelva el mismo cobro sin llamar otra vez a pey. Dura 24 horas.
- Vigencia: 10 minutos para QR y solicitud al celular, 24 horas para link. Un
  pago se acepta hasta 2 minutos después de la vigencia. El link solo está
  disponible si la instalación conoce la dirección HTTPS del sitio (`WEB_URL`
  en local, contexto `webUrl` en CDK) **y** el dueño lo encendió en Ajustes:
  nace apagado, hasta saber si pey permite quitar la tarjeta de su página de
  pago. Apagado, `POST /api/charges` con `LINK` responde `CHANNEL_UNAVAILABLE`
  y la hoja de cobro no lo ofrece.
- Los errores responden `{"code": "...", "message": "..."}` con un código
  estable y un mensaje apto para mostrarse.

### Mi cuenta: el enlace del cliente

Desde la cuenta de un cliente, «Compartir su cuenta» muestra un código para
escanear y el enlace `https://<sitio>/mi-cuenta/#t=<token>`. La app no envía
mensajes: quien comparte es el tendero, desde su teléfono.

- El token es `<customerId>.<versión>.<firma>`, con HMAC-SHA256 de
  `cuenta|<storeId>|<customerId>|<versión>` y la llave de enlaces. No se guarda
  ningún token. Va en el fragmento de la dirección, así que el navegador no lo
  manda al servidor del sitio; a la API viaja solo en `Authorization: Bearer`.
- «Anular» sube la versión del cliente; «Desactivar» lo apaga sin cambiarlo; el
  dueño puede apagar Mi cuenta para todo el negocio en Ajustes. Además caduca a
  los 180 días sin compartirse ni abrirse.
- Un enlace que no sirve responde siempre lo mismo, 404 `LINK_INVALID`, sea
  falso, anulado, desactivado o caducado. La firma se compara en tiempo
  constante antes de leer la base de datos.
- Cada cliente tiene 60 lecturas por minuto; al pasarlas, 429 con
  `retry-after`. Los contadores viven en la tabla y caducan solos.
- Las respuestas llevan `Cache-Control: no-store`, las páginas `noindex` y
  `no-referrer`, y el service worker nunca guarda `/public`. En los registros
  solo hay identificadores internos.

Rutas públicas, en una función Lambda aparte y sin Cognito:

| Ruta | Qué hace |
| --- | --- |
| `GET /public/account` | Todo lo que muestra Mi cuenta, en una llamada |
| `POST /public/charges` | El cliente paga desde su celular: `{"all": true}` o `{"amountCents": n}`, con `channel` `PUSH` o `QR`. Acepta `Idempotency-Key` |
| `GET /public/charges/{id}` | El estado de uno de sus cobros. El de otro cliente responde igual que uno que no existe |
| `POST /public/charges/{id}/verify` | «Ya pagué, revisar»: pregunta a pey y registra por el mismo camino que el aviso |
| `POST /public/charges/{id}/cancel` | Cancela el cobro que el cliente creó y suelta lo apartado |
| `PUT /public/payday` | El cliente fija, cambia o quita su día de pago y su cobro automático. Encenderlo aquí es su consentimiento. 10 cambios cada 10 minutos |
| `POST /public/debts/{id}/dispute` | «No la reconozco»: pone una nota suya en duda con `reason` (`NOT_ME`, `WRONG_AMOUNT`, `ALREADY_PAID`). 5 al día. No se puede si la nota está en un cobro en curso |
| `DELETE /public/debts/{id}/dispute` | Quita su duda mientras la tienda no la haya resuelto |
| `GET /public/receipts/{id}` | Uno de sus comprobantes, completo. El de otro cliente responde igual que uno que no existe |
| `GET /public/receipt` | Comprueba un comprobante con el token de su enlace (`<comprobanteId>.<firma>`). Devuelve folio, fecha, monto, negocio, nombre de pila, canal y si llegó fuera de tiempo; nunca las notas ni el saldo |

```bash
TOKEN=$(curl -s $API/api/customers/<id>/link -H "authorization: Bearer dev-employee" \
  | python -c "import json,sys; print(json.load(sys.stdin)['link']['token'])")
curl -s $API/public/account -H "authorization: Bearer $TOKEN"
```

El enlace de un comprobante no lleva versión: una vez compartido no se puede
anular.

#### Pagar desde su celular

En Mi cuenta, «Pagar desde mi celular» deja elegir cuánto (todo lo disponible u
otra cantidad, desde el abono mínimo) y cómo (solicitud a su celular o código
QR para escanear desde otro). La pantalla espera el pago y cambia sola a
«Pagado»: pregunta cada 3 segundos los primeros dos minutos y después cada 10,
se detiene al vencer el cobro y se retoma al volver a la pestaña. En el
mostrador aparece el aviso «… pagó $100.00 desde su celular».

- El cliente tiene **un solo cobro propio a la vez**. Su id queda en el cliente
  (`customerChargeId`) en la misma transacción que aparta el dinero, con la
  condición de que no haya otro; saldar, vencer o cancelar lo quitan. Pedir
  otra vez lo mismo devuelve el cobro en curso; pedir algo distinto responde
  409 `CHARGE_PENDING` con ese cobro, para seguirlo o cancelarlo. Los cobros
  que hace la tienda no cuentan para esta regla, pero sí bajan lo disponible.
- Vale 10 minutos por los dos canales. Al vencer se suelta lo apartado; Mi
  cuenta suelta los cobros vencidos antes de decir cuánto se puede pagar.
- Límites por cliente: 5 cobros nuevos cada 10 minutos, 20 al día (ventanas de
  24 horas en UTC) y 10 revisiones cada 10 minutos. Se responde 429 con la
  espera. Un doble toque o repetir el mismo cobro no cuenta.
- Si pey rechaza la solicitud al celular se responde 502
  `PAYMENTS_UNAVAILABLE`, lo apartado se suelta y la pantalla ofrece el código
  QR. Si pey responde 429 tras sus reintentos, 503 `PAYMENTS_BUSY`.

Para probarlo a mano: abre el enlace de un cliente en otra ventana, crea el
cobro y págalo con el simulador. El id del cobro aparece en
`GET /api/customers/<id>/debts`, en `pendingCharges`.

```bash
npm run emit -- normal --charge <id>     # el cliente paga: su página pasa a «Pagado»
npm run emit -- push-rejected            # antes de crear el cobro: la solicitud al celular falla
```

Si tu `.env.local` es anterior a Mi cuenta, `npm run dev` le agrega
`LINK_SIGNING_KEY` con el valor ficticio de `.env.example`. Cambiar esa llave
anula todos los enlaces ya compartidos.

### Día de pago

Cada cliente puede tener un día de pago: cada semana (un día), cada quincena
(15 y último del mes) o cada mes (día 1 a 28, o el último). Lo fija la tienda
en la cuenta del cliente o el cliente en Mi cuenta; se guarda quién y cuándo.
Fijado hoy, empieza en la siguiente fecha.

El **cobro automático a su celular** está apagado por defecto. Se enciende solo
con consentimiento: el cliente lo activa en Mi cuenta, o la tienda marca «… me
lo autorizó». Con él encendido, el proceso del día de pago manda una solicitud
por todo lo disponible:

- Corre cada 15 minutos y lee solo el índice del día de pago (`GSI1PK = PAYDAY`,
  `GSI1SK = <fecha>#<clienteId>`): a quienes les toca hoy o quedaron atrasados.
- Antes de mandar nada **vence los cobros caducados de todo el negocio**: lee
  por su índice (`GSI1PK = PENDING`) solo los pendientes cuya vigencia ya pasó,
  en lotes de 25 y hasta 200 por ejecución, y suelta lo que apartaban. Así un
  cobro que nadie volvió a mirar queda vencido en 15 minutos como máximo. Las
  rutas públicas (`/public/account`, pagar desde el celular) **solo vencen los
  cobros del propio cliente**: quien entra con su enlace nunca cambia cobros de
  otros. Las rutas con sesión siguen venciendo lo caducado al leer una cuenta o
  al crear un cobro. No hay índice de cobros por cliente.
- Manda la solicitud si ya pasó la hora del negocio (10:00 la primera, 18:00 la
  segunda; se cambian en Ajustes), no es horario de silencio (21:00 a 8:00,
  constante del código), el cliente tiene saldo disponible y cobro automático,
  no tiene un cobro de día de pago pendiente y no ha pagado hoy.
- **Máximo 2 solicitudes automáticas por fecha.** Cada intento se cuenta antes
  de llamar a pey con una escritura condicional sobre `PAYRUN#<fecha>#<cliente>`
  (caduca a los 90 días): dos ejecuciones simultáneas mandan una sola.
- La solicitud vale 10 minutos (`paydayPushValiditySeconds`, 600).
- Si pey responde con límite de llamadas, se detiene y devuelve el intento; la
  siguiente ejecución continúa. Si pey rechaza la solicitud, el cliente queda
  en «No se pudo mandar» y no se reintenta ese día.
- Las fechas pasadas avanzan a la siguiente sin enviar nada.
- Revisa hasta 200 clientes por ejecución; el resto sigue en la siguiente.

En local el proceso se corre a mano, con fecha y hora simuladas si se piden
(hora del negocio, `STORE_TIMEZONE`):

```bash
npm run payday                                       # una ejecución, a la hora del reloj
npm run payday -- --at "2026-12-11 10:05"            # mueve el reloj y ejecuta
npm run payday -- --at "2026-12-11 09:00" --no-run   # solo mueve el reloj
npm run payday -- --reset-clock                      # vuelve a la hora real
```

El reloj simulado lo comparten la API local, este comando y `npm run emit`: es
el desfase guardado en `.local/reloj.json` (`FIADO_SIMULATED_CLOCK`), y sigue
avanzando desde la hora que se le dio. No hace falta reiniciar nada. Dentro de
Lambda la aplicación se niega a arrancar con esa variable.

Para verlo completo: mueve el reloj a un jueves, fija a un cliente «cada
viernes» con cobro automático, corre `--at` con el viernes a las 10:05 y mira
«Hoy cobran» en la Libreta. Paga el cobro con `npm run emit -- normal --charge
<id>` o corre de nuevo a las 18:05 para el segundo intento.

Los avisos de mostrador y las vigencias siguen ese reloj. Si mezclas datos
hechos a la hora real con otros hechos a una hora simulada, los avisos pueden
llegar desordenados: para una demostración limpia, `npm run db:reset` antes de
mover el reloj y `--reset-clock` al terminar. Si tu `.env.local` es anterior,
`npm run dev` le agrega `FIADO_SIMULATED_CLOCK`.

### Qué pasa con cada pago

El webhook y "verificar pago" terminan en el mismo caso de uso. El cobro se
localiza siempre por la referencia de pey (índice 2); la metadata sola no basta.
Si el pago es nuevo, corresponde a un cobro pendiente y el monto es exacto, una
sola transacción de DynamoDB guarda el pago, pasa el cobro a `PAID`, aplica cada
asignación a su nota (que queda `PAID` si se completó), baja el saldo y lo
apartado del cliente, crea el comprobante con su folio y escribe el aviso de
mostrador. Cada pago que salda deja exactamente un comprobante; el folio
(`F-XXXX-XXXX`, sin `0`, `O`, `1`, `I` ni `L`) es único por una escritura
condicional y, si choca, se genera otro.

| Situación | Resultado | Motivo de la excepción |
| --- | --- | --- |
| Mismo `webhook-id` o mismo `transactionId` | Sin efecto, responde 200 | Ninguna |
| Cobro pendiente, pago dentro de la vigencia | Salda con sus asignaciones; comprobante | Ninguna |
| Cobro pendiente que ya venció y aún no se soltó | Salda con sus asignaciones; comprobante «fuera de tiempo» | Ninguna |
| Cobro vencido o cancelado (pago tardío) | Si cabe en lo disponible del cliente, se aplica de la nota más vieja a la más nueva; comprobante «fuera de tiempo» y aviso `LATE_PAYMENT_APPLIED` | Ninguna |
| Otro pago para un cobro ya pagado (pago adicional) | Igual: se aplica a lo disponible del cliente, con su propio comprobante | Ninguna |
| Pago tardío o adicional mayor a lo disponible del cliente | Se guarda el pago; ninguna deuda cambia | `OVERPAYMENT` |
| Pago tardío o adicional que necesitaría más de 20 notas | Se guarda el pago; ninguna deuda cambia | `NO_ACTIVE_CHARGE` (tardío) o `SECOND_PAYMENT` (adicional) |
| Monto distinto al del cobro, vigente o no | Se guarda el pago; nunca se aplica solo | `AMOUNT_MISMATCH` |
| Cobro inexistente | Se guarda el pago | `NO_ACTIVE_CHARGE` |
| `apiKeyId` que no es el de la instalación | Se guarda el pago; no salda | `FOREIGN_API_KEY` |
| Firma inválida | 401, no se guarda nada | Ninguna |
| `storeId` ajeno en la metadata | Se guarda bajo el negocio de la instalación | `STORE_MISMATCH` |
| Firmado pero ilegible | 200, se guarda la entrega | `MALFORMED_EVENT` |
| Pago aplicable cuyas notas cambian en los tres intentos de escribirlo | 200, se guarda el pago; ninguna deuda cambia. El dueño lo aplica con «Reintentar aplicar» (`POST /api/exceptions/{id}/retry`), que pasa por la misma decisión y cierra el caso en la misma transacción | `SETTLEMENT_CONFLICT` |

Lo que otro cobro vigente tiene apartado nunca se toca al aplicar un pago
tardío o adicional. Perdonar una nota no genera comprobante ni cuenta como
cobrado. Cuando un aviso trae varios pagos, se registran uno tras otro: el
segundo se decide con el saldo que dejó el primero.

El día de un pago en el corte es el día en que se registró, en la zona horaria
del negocio (`STORE_TIMEZONE`, por defecto `America/Mexico_City`). La zona se
resuelve con `zoneinfo`; el paquete `tzdata` va en la capa de Lambda para no
depender de que el sistema traiga la base de zonas.

La comprobación del `apiKeyId` necesita saber cuál es el de la instalación: es
un identificador, no un secreto. En local va en `PEY_API_KEY_ID` (el simulador
usa el suyo); en AWS, en el contexto de CDK `peyApiKeyId`. Si no se configura,
esa comprobación no se hace.

### Operación manual de pey

La Lambda temporal `pey_ops` crea un QR suelto y lo concilia, igual que con
`aws lambda invoke`. Sus pagos no pertenecen a ningún cobro del fiado, así que
quedan guardados con una excepción `NO_ACTIVE_CHARGE`:

```bash
npm run invoke -- pey_ops '{"action": "create_qr", "amountCents": 250}'
npm run invoke -- pey_ops '{"action": "verify", "channel": "QR", "reference": "<peyQrId>"}'
```

En PowerShell las comillas del JSON se escapan distinto: usa
`'{\"action\": \"create_qr\"}'` o corre el comando desde Git Bash.

### pey real desde local

1. En `.env.local` pon `FIADO_PAYMENTS_MODE=pey` y llena `PEY_API_KEY`. Ese
   valor nunca va en el repositorio. `PEY_BANK_ACCOUNT_ID` se deja vacío: los
   cobros llegan a la cuenta CoDi vinculada a la API key (ver
   [La cuenta que recibe los cobros](#la-cuenta-que-recibe-los-cobros)).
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
npm run synth:demo   # la variante de demostración (-c demoMode=true)

# De punta a punta, con dos navegadores (tendero y oficina) y el simulador de pey.
# Levanta la API y la web locales si no están ya en marcha.
cd ../e2e
npm ci
npx playwright install chromium   # una sola vez
npm test
npm run test:demo    # el recorrido del jurado, en el entorno de demostración (:8788 y :3100)
```

Los recorridos de punta a punta usan Playwright (`e2e/`). Necesitan DynamoDB
Local en marcha (`docker compose up -d`) y, al terminar, `npm run check:saldos`
debe responder «Los saldos cuadran».

`e2e/tests/accesibilidad.spec.ts` revisa con axe-core (`@axe-core/playwright`,
reglas WCAG 2.1 A y AA) las pantallas de la tienda y del cliente, con sus hojas
abiertas. Es una revisión automática: no sustituye a la prueba con lector de
pantalla.

Si vienes de una versión anterior, recrea la tabla local con `npm run db:reset`:
el modelo de notas y cobros cambió y no hay lectura compatible. Los casos de
«Por revisar» abiertos se cuentan ahora por un índice que los casos viejos no
tienen.

`npm run synth` construye además la capa de dependencias de las Lambdas con
`pip` para Linux ARM64, sin Docker. Las versiones están en
`services/layer/requirements.txt`.

## Desplegar

Los pasos completos y en orden, de la cuenta nueva de AWS al borrado final,
están en [docs/despliegue.md](docs/despliegue.md). Lo que sigue es el resumen.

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
   [docs/despliegue.md](docs/despliegue.md)):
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

## Declaración de componentes

Servicios y piezas de terceros que usa Fiado:

| Componente | Para qué | Qué datos recibe |
| --- | --- | --- |
| AWS (CDK, Lambda, API Gateway, DynamoDB, Cognito, S3, CloudFront) | Toda la infraestructura | Los datos del negocio, en la cuenta de AWS de la tienda |
| pey | Cobros CoDi (QR, solicitud al celular y link de pago) y sus avisos | Monto, concepto y celular del cobro |
| ElevenLabs | Voz de la bocina («Voz de Fiado») | Ninguno de clientes. Los audios se generaron una sola vez, desde una máquina de desarrollo, con las palabras del catálogo (números y avisos). La aplicación desplegada nunca llama a ElevenLabs |
| Next.js, React, Tailwind CSS, lucide-react, qrcode | Aplicación web | Ninguno: corren en el navegador |
| Nunito | Tipografía, servida desde el propio sitio | Ninguno |

## Convenciones

- Commits con [Conventional Commits](https://www.conventionalcommits.org/).
- Los montos se manejan en centavos, como enteros.
- Nunca llaves, secretos ni datos personales reales en el código, las pruebas
  o los commits. Solo datos ficticios.
