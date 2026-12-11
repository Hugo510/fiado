# Arquitectura en AWS: libreta de fiado con cobro CoDi

Dec 5, 2026 · Equipo AMIR

La libreta de fiado se construye sobre AWS sin servidores: todo se despliega con AWS CDK, la API corre en Lambda con Python detrás de API Gateway y los datos viven en DynamoDB. Este documento es la especificación para implementarla en Claude Code.

## Decisiones de arquitectura

| Decisión | Elección | Motivo |
| --- | --- | --- |
| Infraestructura | AWS CDK, un solo `cdk deploy` para todo | Toda la infraestructura queda en código y se levanta o se borra con un comando. |
| Lenguaje de CDK | TypeScript | El equipo ya trabaja en TypeScript. Las funciones van en Python. |
| API | API Gateway HTTP API con funciones Lambda en Python | Sin servidores que administrar y con cobro por uso. |
| Datos | DynamoDB, una sola tabla | Cobro por uso. Las escrituras condicionales y las transacciones resuelven los pagos repetidos. |
| Aplicación web | Next.js con TypeScript, exportada como sitio estático en S3 y CloudFront | Se despliega con CDK y no necesita servidor propio. La lógica vive en las Lambdas. |
| Identidad y roles | Cognito con dos grupos: dueño y empleado | API Gateway valida el token sin código propio. Los permisos se aplican en el servidor. |
| Aviso en mostrador | Consulta periódica a un registro de eventos, cada 2 o 3 segundos | Es lo más simple que funciona en una semana. Un canal WebSocket queda como mejora. |
| Secretos | La llave de pey y el secreto del webhook en Parameter Store de AWS, como parámetros cifrados | Nunca en el repositorio, en el navegador ni en variables visibles. |
| Alcance | Una instalación por negocio | Las reglas piden que cada negocio cobre a su propia cuenta con sus credenciales. |
| Cuenta que recibe los cobros | La cuenta CoDi vinculada a la API key de pey: los cobros se crean sin `bankAccountId` | Hoy hay una tienda por API key, y pey deposita ahí cuando el campo se omite. El identificador que muestra el portal no sirve para la API. Para varios negocios con una sola API key, cada negocio registraría su cuenta con `POST /bank-account` y guardaría el `id` que devuelve en `STORE#<storeId>` / `META`; el parámetro opcional `pey-bank-account-id` cubre mientras el caso de una sola cuenta registrada por la API. |
| Dinero | Montos en centavos, como enteros | Evita errores de redondeo al comparar el monto esperado con el recibido. |

Tres principios guían el resto:

- **La deuda es el objeto central.** Un cobro existe para saldar deudas, y un pago solo tiene efecto si corresponde a un cobro pendiente.
- **Nada cambia de estado dos veces.** Cada transición es condicional, y lo que no encaja va a una bandeja de excepciones.
- **El empleado nunca ve dinero acumulado.** Ve quién debe y quién pagó. El corte y el historial son del dueño.

## Vista general

&#91;embedded content: arquitectura en AWS · 6 componentes y la API de pey\]

El dueño y el empleado usan la aplicación web. La Lambda de API crea el cobro en pey con la llave guardada en el servidor. El cliente autoriza en la app de su banco. pey avisa por webhook; la Lambda de webhook verifica la firma y salda la deuda en DynamoDB. El mostrador se entera al consultar el registro de eventos.

## Alcance funcional

La primera versión cubre un negocio, dos roles y un ciclo completo: anotar, cobrar, saldar y revisar.

| Caso de uso | Dueño | Empleado |
| --- | --- | --- |
| Dar de alta un cliente con nombre y celular, con su consentimiento | Sí | Sí |
| Anotar un fiado a un cliente | Sí | Sí |
| Ver quién debe y quién ya pagó | Sí | Sí |
| Cobrar: enviar solicitud al celular, mostrar QR o compartir link | Sí | Sí |
| Recibir el aviso de "pagado" en el mostrador | Sí | Sí |
| Ver montos acumulados, corte del día e historial | Sí | No |
| Revisar y conciliar excepciones | Sí | No |
| Cancelar una deuda o corregir un monto | Sí | No |
| Invitar o dar de baja a un empleado | Sí | No |

Queda fuera de la primera versión:

- Pagos parciales. Un cobro cubre deudas completas.
- Intereses, recargos o fechas de vencimiento con penalización.
- Varios negocios en una misma instalación.
- Reembolsos. La API documentada no los ofrece.

## Modelo de datos en DynamoDB

Una sola tabla con clave de partición `PK` y clave de orden `SK`, más dos índices secundarios. La unicidad de cada pago se garantiza con una escritura condicional sobre el identificador de la transacción.

### Entidades

| Entidad | PK | SK | Atributos principales |
| --- | --- | --- | --- |
| Negocio | `STORE#<storeId>` | `META` | nombre, `bankAccountId` de pey (solo si el negocio registró su cuenta con `POST /bank-account`; hoy no se usa), fecha de alta |
| Cliente | `STORE#<storeId>` | `CUST#<customerId>` | nombre, celular de 10 dígitos, consentimiento y su fecha, saldo (`balanceCents`) apartado por cobros vigentes (`reservedCents`) y en duda (`disputedCents`, `disputedCount`), en centavos. `oldestOpenDebtAt` (fecha de su nota abierta más vieja; no existe si no debe) y `lastPaidAt` (su último pago registrado). De su enlace de Mi cuenta: `linkVersion`, `linkEnabled`, `linkSharedAt` y `linkLastSeenDay`. `customerChargeId`: el cobro pendiente que el cliente creó desde Mi cuenta, si tiene uno |
| Corrida de día de pago | `STORE#<storeId>` | `PAYRUN#<fecha>#<customerId>` | intentos automáticos de esa fecha (máximo 2), último cobro y resultado (`SENT`, `FAILED`); caduca a los 90 días |
| Configuración | `STORE#<storeId>` | `SETTINGS` | `publicAccountEnabled`, `minPartialCents`, `linkIdleDays`, `paydayHour`, `paydayRetryHour`, `paydayPushValiditySeconds`. Lo que no está guardado sale de la configuración de la instalación |
| Contador de límite | `STORE#<storeId>` | `RATE#<sujeto>#<acción>#<ventana>` | llamadas de esa ventana; caduca solo. El sujeto es el cliente o, al comprobar un comprobante, `RCPT:<id>` |
| Deuda | `STORE#<storeId>` | `DEBT#<debtId>` | `customerId`, concepto, monto en centavos, pagado (`paidCents`), apartado (`reservedCents`), perdonado (`forgivenCents`), disponible (`availableCents`), estado, quién la anotó (`createdBy`) y su etiqueta (`createdByLabel`), fechas. Si se perdonó: `forgiveReason` (`FORGIVEN` o `SETTLED_OUTSIDE`). Si el cliente la puso en duda: `disputedAt`, `disputeReason` y, al resolverla, `disputeResolvedAt`, `disputeResolution`, `disputeResolvedBy` |
| Cobro | `STORE#<storeId>` | `CHARGE#<chargeId>` | `customerId`, asignaciones (nota y centavos, máximo 20), monto, canal, origen (`COUNTER`, `CUSTOMER`, `PAYDAY`), tipo (`FULL` o `PARTIAL`), referencia de pey, estado, vigencia, quién lo creó y su etiqueta (`createdByLabel`) |
| Pago | `STORE#<storeId>` | `PAY#<transactionId>` | `chargeId`, monto recibido, `datePaid`, `numRef`, tipo de evento, `receiptId` y folio si saldó |
| Comprobante | `STORE#<storeId>` | `RCPT#<receiptId>` | folio, cliente y su nombre de pila, monto, fecha de registro y de pago, canal, origen, tipo, cómo se aplicó (`CHARGE`, `LATE`, `ADDITIONAL`), fuera de tiempo, líneas (nota, concepto, centavos), saldo después, `transactionId`, `chargeId`. Si el cobro se creó en el mostrador: `chargedBy` y `chargedByLabel`. El id empieza con la fecha de registro, así que ordena por tiempo |
| Cierre por fuera | `STORE#<storeId>` | `CLOSEOUT#<fecha>#<debtId>` | centavos que faltaban, fecha, quién la cerró y su etiqueta. Se escribe en la misma transacción que cierra la nota con «Se pagó por fuera» |
| Folio | `STORE#<storeId>` | `FOLIO#<folio>` | `receiptId`. Se escribe con condición de que no exista: garantiza que el folio sea único |
| Excepción | `STORE#<storeId>` | `EXC#<fecha>#<transactionId>` o `EXC#<fecha>#WH#<webhook-id>` | motivo, monto, `chargeId` si se conoce, estado de conciliación |
| Evento de mostrador | `STORE#<storeId>` | `EVT#<segundo>#<milésimas>-<sujeto>` | tipo (`CHARGE_PAID`, `LATE_PAYMENT_APPLIED`, `DEBT_DISPUTED`, `PAYMENT_HELD`), nombre del cliente, `chargeId`, monto, `partial` si fue abono; caduca a las 24 horas. Las milésimas ordenan los avisos de un mismo segundo como se escribieron |
| Entrega de webhook | `WH#<webhook-id>` | `WH` | fecha de recepción; caduca sola |

### Estados

| Entidad | Estados | Transiciones permitidas |
| --- | --- | --- |
| Deuda | `OPEN`, `PAID`, `CANCELLED`, `FORGIVEN` | `OPEN` → `PAID` cuando lo pagado llega al monto. `OPEN` → `CANCELLED` solo por el dueño, sin pagos ni apartado. `OPEN` → `FORGIVEN` cuando el dueño perdona el resto de una nota con pago parcial y sin apartado. «En cobro» no es un estado: es `reservedCents > 0`. |
| Cobro | `PENDING`, `PAID`, `EXPIRED`, `CANCELLED` | `PENDING` → `PAID` una sola vez. `PENDING` → `EXPIRED` al vencer. `PENDING` → `CANCELLED` si el tendero lo cancela o pey rechaza la solicitud. Al vencer o cancelarse se suelta lo apartado. |
| Excepción | `OPEN`, `RESOLVED` | La cierra el dueño con una nota. |

### Índices y patrones de acceso

| Necesidad | Cómo se resuelve |
| --- | --- |
| Listar clientes, deudas o cobros del negocio | Consulta por `PK` con prefijo de `SK` |
| Deudas de un cliente | Índice 1: `GSI1PK = CUST#<customerId>`, `GSI1SK = DEBT#<fecha>#<id>` mientras está abierta y `DEBTX#<fecha de cierre>#<id>` al cerrarse; cobrar lee solo las abiertas, de la más vieja a la más nueva |
| Cobros pendientes, para el barrido de vigencias | Índice 1: `GSI1PK = PENDING`, `GSI1SK = <vigencia>#<chargeId>`, solo mientras el cobro está pendiente; el barrido nunca recorre los cobros del negocio |
| Encontrar el cobro a partir de un webhook | Índice 2: `GSI2PK = PEYREF#<referencia>`, donde la referencia es el `id` del QR, el `transactionId` de la solicitud al celular o el `id` del link |
| A quién le toca pagar hoy (proceso del día de pago y «Hoy cobran») | Índice 1: `GSI1PK = PAYDAY`, `GSI1SK = <nextDueDate>#<customerId>`, solo en clientes con día de pago; se lee hasta la fecha de hoy, por lotes |
| Contar un intento automático | `UpdateItem` sobre `PAYRUN#<fecha>#<customerId>` con la condición de que los intentos sean los que se leyeron: dos ejecuciones simultáneas no mandan dos solicitudes |
| Saber si un pago ya se procesó | Escritura de `PAY#<transactionId>` con condición de que no exista |
| Saber si una entrega de webhook ya llegó | Escritura de `WH#<webhook-id>` con condición de que no exista |
| Novedades para el mostrador | Consulta de `EVT#` posteriores al último aviso visto. La web pide con 10 segundos de traslape y descarta los que ya vio, para no perder un aviso confirmado un instante tarde |
| Comprobantes de un cliente | Índice 1: `GSI1PK = CUST#<customerId>`, `GSI1SK = RCPT#<fecha>#<id>`, del más reciente al más viejo, paginado de 20 en 20 |
| Comprobante por folio | Lectura de `FOLIO#<folio>` y luego de `RCPT#<receiptId>` |
| Abrir Mi cuenta | Lectura por llave del cliente y de `SETTINGS`; notas abiertas y comprobantes por el índice 1; cobros en curso por el índice de pendientes |
| Contar una llamada pública | `UpdateItem` con `ADD` sobre el contador de la ventana |
| Cuántos casos de «Por revisar» siguen abiertos, y cuántos llevan más de un día | Índice 1: `GSI1PK = EXCOPEN`, `GSI1SK = <fecha>#<sujeto>`, solo mientras el caso está abierto; se cuenta con una consulta `COUNT`, sin leer los casos. Resolver el caso lo saca del índice |
| Corte del día | Tres consultas por rango de llave sobre `PK`: comprobantes `RCPT#` (lo cobrado), notas `DEBT#` (lo fiado) y excepciones `EXC#` del día. Los ids de comprobantes y notas empiezan con su fecha, así que el rango del día (medianoche a medianoche en la zona del negocio) se pide directo; nada lee la tabla completa |
| Fiado en la calle | La lista de clientes (cada uno trae su saldo, lo en duda, `oldestOpenDebtAt` y `lastPaidAt`) y tres consultas por rango de llave: comprobantes `RCPT#` de 30 días, notas `DEBT#` creadas en 7 días y cierres `CLOSEOUT#` de 30 días. Nunca lee las notas del negocio |

El saldo del cliente se actualiza en la misma transacción que la deuda y el pago, para que nunca queden desfasados. Apartar, saldar y soltar son cada una una sola transacción con condiciones y hasta 3 intentos; el detalle está en `docs/fiado-de-dos-lados.md`, sección 4.4. El verificador `npm run check:saldos` comprueba el invariante: saldo del cliente = suma de lo que falta de sus notas, y apartado del cliente = suma de lo apartado de sus notas = suma de sus cobros pendientes; lo pagado de cada nota = suma de las líneas de sus comprobantes, y cada folio apunta a un solo comprobante.

## API propia

Todas las rutas bajo `/api` exigen un token de Cognito. La ruta del webhook no lleva token: se protege con la firma. Las rutas bajo `/public` tampoco llevan token de Cognito: quien llama manda en `Authorization: Bearer` el token firmado de su enlace, y las atiende una función Lambda aparte.

| Método y ruta | Qué hace | Rol |
| --- | --- | --- |
| `GET /api/me` | Devuelve el usuario, su rol y el negocio | Ambos |
| `GET /api/customers` | Lista clientes con su estado: debe o al corriente | Ambos. El empleado recibe el saldo y lo disponible de cada cliente; no recibe sumas de varios clientes. |
| `POST /api/customers` | Alta de cliente con consentimiento | Ambos |
| `GET /api/customers/{id}/debts` | Deudas del cliente | Ambos |
| `POST /api/debts` | Anota un fiado | Ambos |
| `POST /api/debts/{id}/cancel` | Cancela una deuda abierta, sin pagos ni apartado | Dueño |
| `POST /api/debts/{id}/forgive` | Perdona el resto de una nota con pago parcial | Dueño |
| `POST /api/debts/{id}/settle-outside` | «Se pagó por fuera»: cierra lo que falta sin que sea un pago. No genera comprobante ni cuenta como cobrado; guarda quién y cuándo | Ambos |
| `GET /api/disputes` | Notas en duda con su cliente. Lee solo a los clientes que tienen alguna | Ambos |
| `POST /api/debts/{id}/dispute/resolve` | Resuelve una nota en duda con `resolution`: `KEPT` (sí es suya) o `SETTLED_OUTSIDE`, cualquiera; `CANCELLED` o `FORGIVEN`, solo el dueño | Ambos |
| `POST /api/charges` | Crea un cobro con `debtIds` (todo lo disponible de esas notas) o con `customerId` y `amountCents` (abono, primero a la nota más vieja). Canal: `PUSH`, `QR` o `LINK` | Ambos |
| `POST /api/charges/{id}/cancel` | Cancela un cobro pendiente y suelta lo apartado | Ambos |
| `GET /api/charges/{id}` | Estado del cobro | Ambos |
| `GET /api/events?since=` | Novedades para el mostrador, con la hora del servidor (`now`) | Ambos |
| `GET /api/customers/{id}/receipts?cursor=` | Comprobantes del cliente, paginados | Ambos |
| `GET /api/receipts/{id}` | Un comprobante | Ambos |
| `GET /api/receipts?folio=` | Comprobante por folio; 404 si no existe | Ambos |
| `GET /api/customers/{id}/link` | Enlace de Mi cuenta para compartir | Ambos |
| `POST /api/customers/{id}/link/rotate` | Anula el enlace y devuelve uno nuevo | Ambos |
| `PUT /api/customers/{id}/link` | Activa o desactiva el enlace | Ambos |
| `PUT /api/customers/{id}/payday` | Fija, cambia o quita el día de pago del cliente | Ambos |
| `POST /api/customers/{id}/payday/push` | Manda ahora el cobro del día de pago | Ambos |
| `GET /api/paydays/today` | «Hoy cobran» | Ambos |
| `GET` y `PUT /api/settings` | Ajustes del negocio | Dueño |
| `GET /api/summary?date=` | Corte del día (por rango de llave, en la zona del negocio) | Dueño |
| `GET /api/dashboard` | «Fiado en la calle»: total, antigüedad, quién debe más, la semana, cómo cobró, quién anotó y cobró, notas en duda y lo que se cerró con CoDi y por fuera. No lee las notas del negocio | Dueño |
| `GET /api/exceptions` | Bandeja de excepciones | Dueño |
| `POST /api/exceptions/{id}/resolve` | Cierra una excepción con nota | Dueño |
| `POST /api/exceptions/{id}/retry` | Reintenta aplicar un pago guardado por `SETTLEMENT_CONFLICT` | Dueño |
| `POST /webhooks/pey` | Recibe los avisos de pey | Sin token, firma obligatoria |
| `PUT /public/payday` | El cliente fija su día de pago y su cobro automático | Sin Cognito: token firmado del enlace |
| `GET /public/account` | Mi cuenta del cliente | Sin Cognito: token firmado del enlace |
| `POST /public/charges` | El cliente crea su cobro: todo o una cantidad, por solicitud al celular o QR | Sin Cognito: token firmado del enlace |
| `GET /public/charges/{id}` | Estado de uno de sus cobros | Sin Cognito: token firmado del enlace |
| `POST /public/charges/{id}/verify` | «Ya pagué, revisar» | Sin Cognito: token firmado del enlace |
| `POST /public/charges/{id}/cancel` | Cancela el cobro que el cliente creó | Sin Cognito: token firmado del enlace |
| `GET /public/receipts/{id}` | Uno de sus comprobantes | Sin Cognito: token firmado del enlace |
| `GET /public/receipt` | Comprobación pública de un comprobante | Sin Cognito: token firmado del comprobante |

Reglas del contrato:

- Los montos viajan en centavos como enteros. La conversión a pesos ocurre solo al llamar a pey y al mostrar en pantalla.
- `POST /api/charges` acepta una clave de idempotencia del cliente, para que un doble toque no cree dos cobros.
- Los errores responden con un código estable y un mensaje legible, sin detalles internos.
- La respuesta para el empleado se filtra en el servidor. Ocultar campos en la pantalla no cuenta como permiso. El empleado ve saldo y disponible por cliente; el corte, el total «Por cobrar» y cualquier suma de varios clientes son solo del dueño, y en la Libreta el empleado ve cuántos clientes deben.

## Integración con pey

La API de pey vive en `https://api.pey.mx` y se autentica con la llave como token Bearer. Los datos de esta sección salen de su [especificación OpenAPI](https://docs.pey.mx/openapi.json), versión 2026-10-20, y de sus páginas de [webhooks](https://docs.pey.mx/docs/webhooks/introduction/).

### Tres canales de cobro

| Canal | Llamada | Campos que se envían | Respuesta que se guarda |
| --- | --- | --- | --- |
| Solicitud al celular | `POST /codi/pn` | `amount` mayor a 0, `phoneNumber` de 10 dígitos, `concept`, `expiration`, `metadata` | `transactionId` y `codiId` |
| QR en mostrador | `POST /codi/qr` | `amount`, `concept` de hasta 40 caracteres, `expiration`, `generateImage`, `metadata` | `id`, `qrString` y `qrImage` |
| Link de pago | `POST /payment-link/create` | `amount`, `successUrl` y `backUrl` en HTTPS, `clientReferenceId`, `metadata` | `id` y `url` |

Decisiones sobre esos campos:

- **`metadata` lleva `storeId` y `chargeId`.** pey la devuelve en el webhook, así que el cobro se localiza sin depender de un solo identificador.
- **Todo QR lleva vigencia.** Por defecto un QR no expira y puede pagarse varias veces. Se envía `expiration` con el mínimo permitido de 360 segundos o un valor corto mayor.
- **La solicitud al celular vence en 360 segundos si no se indica otra cosa.** Para el fiado conviene una vigencia más larga. El máximo permitido no está documentado y hay que probarlo.
- **`clientReferenceId` del link lleva el `chargeId`.** `isMultiplePayments` se deja en falso.
- **El QR se dibuja en el navegador a partir de `qrString`.** Así se evita pedir la imagen.

### Eventos que se escuchan

| Evento | Cuándo llega | Campos útiles |
| --- | --- | --- |
| `codi.qr.payment_received` | Cada pago de un QR | `transactionId`, `codiQrId`, `apiKeyId`, `amount`, `metadata`, `datePaid`, `numRef` |
| `codi.pn.payment_received` | Pago de una solicitud al celular | `transactionId`, `apiKeyId`, `amount`, `metadata`, `datePaid`, `numRef` |
| Actualización de link de pago | Cambio de estado del link | Por confirmar en la documentación del evento |
| Actualización de cuenta bancaria | La cuenta pasa a `ACTIVE` | Sirve para avisar que ya se puede cobrar |

### Qué hace la Lambda de webhook

1. Lee el cuerpo tal como llegó, sin reinterpretarlo.
2. Verifica la firma con la librería oficial de Standard Webhooks para Python y el secreto guardado. Si falla, responde con error y no procesa nada.
3. Registra el encabezado `webhook-id` con una escritura condicional. Si ya existía, responde 200 y termina.
4. Localiza el cobro por `metadata.chargeId` y lo confirma contra la referencia de pey en el índice 2.
5. Compara `apiKeyId` y el monto recibido con el monto esperado.
6. Ejecuta una sola transacción de DynamoDB: crea el pago si no existe, pasa el cobro de `PENDING` a `PAID`, aplica cada asignación a su nota, descuenta el saldo del cliente (con condición sobre el saldo leído), crea el comprobante y su folio, y escribe el evento de mostrador. Un pago tardío o adicional hace lo mismo sobre lo disponible del cliente, sin tocar el cobro.
7. Responde 200 en cuanto la transacción termina.

### Excepciones

| Situación | Resultado |
| --- | --- |
| Mismo `webhook-id` o mismo `transactionId` otra vez | Sin efecto. Responde 200. |
| Otro `transactionId` para un cobro ya pagado (pago adicional) | Si cabe en lo disponible del cliente se aplica de la nota más vieja a la más nueva, con su comprobante. Si es mayor: excepción `OVERPAYMENT`. Si necesita más de 20 notas: excepción "segundo pago". |
| Pago de un cobro vencido o cancelado (pago tardío) | Igual que el adicional, con comprobante «fuera de tiempo». Si es mayor a lo disponible: `OVERPAYMENT`. Si necesita más de 20 notas: "pago sin cobro vigente". |
| Monto distinto al esperado | Se guarda el pago y se abre una excepción, esté vigente el cobro o no. Nunca se aplica solo. |
| Cobro inexistente | Se guarda el pago y se abre una excepción "pago sin cobro vigente". |
| `apiKeyId` distinto al de la instalación | Se guarda el pago y se abre una excepción "apiKeyId ajeno". Ninguna deuda cambia. |
| `storeId` de la metadata distinto al de la instalación | El pago se guarda bajo el negocio configurado y se abre una excepción. La llave del pago nunca depende de la metadata. |
| Evento con firma válida pero mal formado | Responde 200, se guarda la entrega y se abre una excepción con el motivo, sin el cuerpo del aviso. |
| Firma inválida | Se rechaza sin guardar el contenido. |

El dinero de una excepción ya está en la cuenta del negocio. El sistema no lo devuelve: lo muestra al dueño para que lo arregle con su cliente.

### Mi cuenta y la Lambda pública

El cliente abre `https://<sitio>/mi-cuenta/#t=<token>`. El token (`<customerId>.<versión>.<firma>`, HMAC-SHA256 con una llave propia) va en el fragmento y solo viaja a la API en `Authorization`. La Lambda pública:

1. Comprueba la firma en tiempo constante, sin leer la base de datos.
2. Lee al cliente y la configuración, y revisa versión, estado del enlace, caducidad por desuso (180 días) y el interruptor del negocio. Todo lo que no sirve responde el mismo 404 `LINK_INVALID`.
3. Cuenta la llamada contra el límite del cliente (60 lecturas por minuto) y, si se pasó, responde 429 con el tiempo de espera.
4. Anota la apertura del día, como mucho una vez al día, y responde con `Cache-Control: no-store`.

Es una función separada de la API del negocio, con concurrencia reservada opcional (apagada por defecto, contexto `publicConcurrency`), y sus rutas llevan un límite propio en API Gateway. Ese límite es común a todos los clientes: un abuso sostenido puede dejar sin Mi cuenta a los demás durante ese rato, pero nunca afecta a la tienda. La llave de enlaces vive en Parameter Store; la leen la Lambda pública (para comprobar) y la de API (para armar el enlace que la tienda comparte).

Desde «Pagar desde su celular» esta función también crea cobros. Por eso lee la llave y la cuenta de pey y puede escribir en la tabla (`PutItem` y `UpdateItem`, dentro de las mismas transacciones que usa la API del negocio). Sigue sin leer el secreto del webhook y sin poder borrar ni recorrer la tabla. Lo que la protege de un abuso son la firma del enlace, comprobada antes de cualquier lectura, y los límites por cliente: 5 cobros nuevos cada 10 minutos, 20 al día y 10 revisiones cada 10 minutos.

El cliente tiene un solo cobro propio pendiente. La transacción que aparta escribe `customerChargeId` en el cliente con la condición de que no exista; las transacciones que saldan, vencen o cancelan ese cobro lo quitan. El verificador del invariante comprueba que la seña y los cobros pendientes de origen `CUSTOMER` coinciden.

El enlace de un comprobante (`/comprobante/#r=<comprobanteId>.<firma>`) usa la misma llave y no lleva versión: no se puede anular. Su comprobación pública devuelve solo folio, fecha, monto, negocio, nombre de pila, canal y si llegó fuera de tiempo.

### Notas en duda

Desde Mi cuenta el cliente puede decir que no reconoce una nota. La misma transacción marca la nota (`disputedAt`, `disputeReason`), deja su `availableCents` guardado en 0, suma `disputedCents` y `disputedCount` en el cliente y escribe el aviso de mostrador `DEBT_DISPUTED`. Toda escritura que aparta una nota exige `availableCents` suficiente, así que ningún cobro, de ningún origen (mostrador, Mi cuenta, día de pago, pago tardío o adicional), puede tomar una nota en duda. Lo disponible del cliente es saldo menos apartado menos en duda.

La tienda la resuelve: «sí es suya» la deja abierta y le devuelve su disponible (`amount − paid − forgiven − reserved`); cancelar, perdonar lo que falta o «se pagó por fuera» la cierran. Queda quién y cuándo (`disputeResolvedBy`, `disputeResolvedAt`, `disputeResolution`). El cliente puede quitar su duda antes de eso; una vez resuelta no puede volver a marcarla. El verificador del invariante comprueba que lo en duda del cliente es la suma de sus notas en duda, que una nota en duda no tiene nada apartado ni disponible, y que el disponible guardado de toda nota coincide con el calculado.

«Se pagó por fuera» usa el mecanismo de perdonar (`FORGIVEN` con `forgiveReason = SETTLED_OUTSIDE`): no es un pago, no genera comprobante ni aviso de mostrador y no cuenta como cobrado.

### Bocina de cobros y modo mostrador

La bocina vive en la web y se alimenta de `GET /api/events`; no agrega rutas.

- **Qué dice.** Solo pagos aplicados (`CHARGE_PAID`, `LATE_PAYMENT_APPLIED`). El monto en palabras y la frase son funciones puras (`web/src/lib/bocina.ts`) con su tabla de casos, de un centavo a $999,999,999.99. Por defecto dice solo el monto («Pago recibido. Cien pesos.»); quien usa el dispositivo activa el nombre de pila («Lupita pagó cien pesos», «Lupita abonó cien pesos»). Un pago de demostración se anuncia como «Pago de demostración», nunca como recibido.
- **Una sola vez, en orden y sin leer lo viejo.** Cada dispositivo guarda los avisos que ya atendió. La edad se mide contra `now`, la hora del servidor: un pago con más de 60 segundos se muestra y no se lee. Las frases se encolan en la fila de `speechSynthesis`, así que no se enciman.
- **Sin voz en español** (o si la voz falla) suena la campanita. En campanita suena una vez por tanda; en silencio, nada.
- **«Por revisar».** Al guardar una excepción, la misma transacción escribe un aviso `PAYMENT_HELD`, sin cliente. Suena distinto, sale en tinta sobre amarillo y no se lee en voz alta.
- **Activación.** Los navegadores exigen un toque antes de permitir audio y voz: «Activar la bocina» aparece hasta que se toca una vez en la sesión. El estado se dice con palabras: «Bocina encendida: cada pago suena aquí» o «Bocina en pausa: revisa la lista».
- **Modo mostrador** (`/mostrador/`). Pide los avisos desde el inicio del día con el mismo `since` y los muestra sin leerlos. No enseña saldos, totales ni notas en duda. Usa `navigator.wakeLock` para mantener la pantalla encendida y lo vuelve a pedir al regresar a la pestaña.
- **Soporte.** `speechSynthesis` y `navigator.wakeLock` son del navegador, sin librerías; ambos piden HTTPS o localhost y ninguno funciona con la pantalla bloqueada. Las versiones de iOS quedan por confirmar en teléfono.

### Fiado en la calle

`GET /api/dashboard` arma el tablero de la dueña sin leer las notas del negocio. El empleado recibe el mismo «sin permiso» que en el corte.

- **Antigüedad.** Cada cliente guarda `oldestOpenDebtAt`. Al anotar se fija solo si el cliente no tenía fecha o la nota es más vieja. Al saldar, cancelar, perdonar o cerrar por fuera solo hay trabajo si la nota que se cierra era la más vieja: la misma transacción pone la fecha de la siguiente nota abierta, o la quita si ya no debe, con condición sobre el saldo del cliente que se leyó; si otro movimiento se adelanta, se reintenta. Una nota en duda sigue abierta y cuenta. La antigüedad es por cliente: todo su saldo cae en el grupo de su nota más vieja (hasta 7 días, 8 a 15, 16 a 30, más de 30), y la pantalla lo dice.
- **Último pago.** `lastPaidAt` se escribe en la transacción que salda.
- **Quién anotó y quién cobró.** La nota, el cobro y el comprobante guardan una etiqueta de la persona: el nombre de su cuenta (atributo `name`, hasta 40 caracteres) o, si no viene, «Dueña» o «Empleado». Nunca el correo. Los pagos que el cliente hizo desde su celular o en su día de pago no son cobro de nadie: no aparecen en este bloque y sí en «Cómo cobró», por origen.
- **De lo que se cerró: con CoDi y por fuera** (7 y 30 días). Con CoDi es todo pago registrado en el periodo, abonos incluidos. Por fuera es lo que faltaba de cada nota cerrada con «Se pagó por fuera». El porcentaje es entero sobre la suma de ambos y suman 100; sin cierres no hay porcentaje. Lo cancelado y lo perdonado no entran. Los cierres por fuera anteriores a este cambio no tienen renglón `CLOSEOUT#` y no se cuentan.

El verificador del invariante comprueba que `oldestOpenDebtAt` es la fecha de la nota abierta más vieja del cliente y que `lastPaidAt` es la de su comprobante más reciente.

### Tienda de demostración

Es **otro despliegue** de la misma aplicación, no un ajuste: se sintetiza con `-c demoMode=true`, que cambia el nombre de los cuatro stacks (`FiadoDemo…`), así que tiene su propia tabla, su propio grupo de usuarios y su propio sitio. En esta entrega se sintetiza y se prueba en local; no se despliega.

**Una sola variable, `DEMO_MODE`.** En AWS la fija CDK desde el contexto; en local, `npm run dev:demo`. Nada la cambia en caliente. Dos candados:

1. El paquete `fiado.demo` (pago simulado, topes, siembra, restablecer, rutas, cuentas de prueba) lanza `DemoModeDisabled` al importarse sin `DEMO_MODE`. Nada fuera de él lo importa al cargar: las Lambdas normales arrancan sin tocarlo.
2. Con `DEMO_MODE` activo, la aplicación solo atiende al negocio `tienda-de-demostracion`: con cualquier otro `STORE_ID` se niega a arrancar. CDK fija ese negocio y su nombre e ignora `storeId` y `storeName`.

**`source = DEMO` no existe fuera de ese despliegue.** «Simular que el cliente pagó» arma el aviso que mandaría pey y lo entrega al mismo caso de uso que registra un pago real, con origen `DEMO` y transacción `DEMO-…`. El caso de uso y la bandeja de pagos rechazan ese origen (y cualquier pago marcado de demostración) si no es la demostración; un aviso de pey nunca produce un pago marcado, porque el campo no se lee de fuera. El comprobante guarda `demo` y lo dice en todas partes: «Pago de demostración. No se movió dinero.», «De demostración» en la comprobación pública, «Pago simulado» como forma de pago, y el corte lo suma aparte de lo cobrado. Nunca dice «confirmado por CoDi».

**Lo que la demostración no deja hacer.** Antes de crear cualquier cobro, del origen que sea, corre una regla de la instalación (`ChargeSettings.before_new_charge`): la solicitud al celular solo sale a los números de `DEMO_PUSH_ALLOWLIST` (contexto `demoPushAllowlist`; vacía por defecto, y entonces ninguna sale, tampoco la del día de pago), y hay un tope diario de cobros (`DEMO_DAILY_CHARGE_LIMIT`, contexto `demoDailyChargeLimit`, 200 por defecto; cuenta en un renglón `RATE#DEMO#charges-day#<día UTC>`). El rechazo por celular no gasta el tope.

**Restablecer.** `POST /api/demo/reset` (solo la dueña) y una función programada cada noche a las 3:00 (hora de la Ciudad de México) usan el mismo caso de uso: borran la partición del negocio y siembran de nuevo. Es la única lectura de una partición completa y el único permiso de borrado de la aplicación, y solo existe en esta variante. El identificador del negocio de demostración se exige tres veces: al construir el borrador, al construir el caso de uso y en cada llamada. La siembra usa los casos de uso normales con el reloj en el pasado y un pey de mentira que no sale a la red; deja seis clientes ficticios (celulares 55 5555 01xx), una nota en duda, un caso en «Por revisar», un pago de hoy y un cliente al que hoy le toca día de pago.

**Rutas solo de la demostración**: `POST /api/charges/{id}/simulate-payment`, `POST /api/demo/reset` y `POST /public/charges/{id}/simulate` (exige el enlace firmado del cliente y cuenta en los mismos límites que crear un cobro). Las Lambdas las registran al cargar solo con `DEMO_MODE`, y API Gateway solo las tiene en esta variante. Una prueba de infra comprueba que la plantilla normal no trae `DEMO_MODE`, ni esas rutas, ni la función de restablecer, ni permiso de borrado.

**La web no adivina.** Sabe que es la demostración porque lo dice el servidor: `store.demo` en `/api/me` y en Mi cuenta, `demo` en cada comprobante y, antes de entrar, `demo` en `/health`. Con eso muestra la franja fija, el botón de simular, «Restablecer la demostración» y la tarjeta «Recorrido», cuyo avance vive en el navegador (`fiado.recorrido`).

**Cuentas de prueba.** En local son las dos identidades de desarrollo, sin contraseña. Para el despliegue, `npm run demo:accounts -- --user-pool-id <id>` crea dueña y empleado en Cognito y pide las dos contraseñas por entrada estándar (sin eco en terminal, o una por línea por tubería). No hay contraseñas en el repositorio, en fixtures ni en la página de entrada.

Límites conocidos:

- Un código real creado antes de restablecer y pagado después llega por el webhook sin su cobro: cae en «Por revisar» como `NO_ACTIVE_CHARGE`. El dinero sí se movió; se devuelve a mano.
- Los renglones `WH#…` (entregas del webhook ya vistas) no son del negocio y no se borran: caducan solos.
- Restablecer mientras alguien usa la tienda puede dejar a medias lo que esa persona estaba haciendo; el invariante de saldos se conserva porque todo se escribe en transacciones sobre lo que exista.
- El tope diario cuenta por día UTC, no por día del negocio.

### Día de pago

EventBridge Scheduler invoca cada 15 minutos una Lambda propia (`fiado.entrypoints.payday`). Primero vence los cobros caducados de todo el negocio: lee por el índice de pendientes solo los que ya pasaron su vigencia, en lotes de 25 y hasta 200 por ejecución, y suelta lo que apartaban. Las rutas públicas solo vencen los cobros del cliente del enlace (`Charges.expire_due_of`); no existe un índice de cobros por cliente, así que el proceso programado es quien garantiza que ningún cobro caducado dure más de 15 minutos. Después lee el índice del día de pago hasta hoy, avanza las fechas pasadas sin enviar nada y, para quien le toca hoy, manda la solicitud al celular si se cumplen las reglas de la sección 8 de `docs/fiado-de-dos-lados.md` (hora del negocio, fuera del horario de silencio, consentimiento, saldo disponible, menos de 2 intentos, sin cobro de día de pago pendiente y sin pago hoy). El intento se cuenta con una escritura condicional antes de llamar a pey; un 429 de pey lo devuelve y detiene la ejecución.

La función lee la llave y la cuenta de pey y escribe en la tabla lo mismo que la API al cobrar; no conoce el secreto del webhook ni la llave de enlaces, y no puede borrar ni recorrer la tabla. La invocación es asíncrona: si la función falla, Lambda reintenta una vez y deja el evento en una cola SQS de fallos; ahí llegan también los eventos que el programador no logra entregar tras 2 reintentos. Un evento con más de 15 minutos se descarta, porque la siguiente ejecución ya hace su trabajo. Una alarma vigila esa cola.

El reloj es un puerto: los casos de uso reciben una función que da segundos Unix. En AWS es el del sistema. En local puede llevar un desfase guardado en un archivo, que comparten la API y los comandos; `bootstrap` se niega a usarlo dentro de Lambda.

## Estructura del repositorio y stacks de CDK

Un solo repositorio con tres carpetas: infraestructura, servicios y aplicación web. Las funciones siguen arquitectura limpia para que el dominio se pruebe sin AWS.

```text
fiado/
├── infra/                      CDK en TypeScript
│   ├── bin/app.ts
│   └── lib/
│       ├── data-stack.ts       tabla e índices
│       ├── auth-stack.ts       Cognito y grupos
│       ├── api-stack.ts        API Gateway, Lambdas, secretos
│       └── web-stack.ts        S3, CloudFront y despliegue del sitio
├── services/                   Python
│   ├── src/fiado/
│   │   ├── domain/             entidades, estados y reglas; sin dependencias
│   │   ├── application/        casos de uso y puertos
│   │   ├── infrastructure/     DynamoDB, cliente de pey, secretos
│   │   └── entrypoints/        handlers de Lambda: api, webhook y public
│   └── tests/                  unitarias de dominio y de casos de uso
├── web/                        Next.js con TypeScript, exportación estática
│   └── src/
│       ├── app/                pantallas de dueño y de empleado
│       ├── features/           clientes, deudas, cobros, mostrador
│       └── lib/                cliente de la API y sesión
└── docs/                       esta especificación y decisiones
```

| Stack | Contiene | Depende de |
| --- | --- | --- |
| Datos | Tabla de DynamoDB con dos índices y caducidad automática | Nada |
| Identidad | Grupo de usuarios de Cognito, grupos de dueño y empleado, cliente web | Nada |
| API | API Gateway, Lambda de API, Lambda de webhook, Lambda pública (Mi cuenta) y Lambda del día de pago con su programador y su cola de fallos, con permisos mínimos sobre la tabla y los secretos | Datos, Identidad |
| Web | Bucket privado, distribución de CloudFront y carga del sitio compilado | API, Identidad |

Convenciones:

- Commits con Conventional Commits.
- Cada Lambda recibe solo los permisos que usa. La de webhook no puede leer la llave de pey; la de API no puede leer el secreto del webhook.
- La dirección de la API y los identificadores de Cognito llegan a la aplicación web como configuración generada en el despliegue, no escritos a mano.

### Métricas y alarmas

Los casos de uso reciben un puerto de telemetría (`application/telemetry.py`). En Lambda lo implementa Powertools con el formato EMF de CloudWatch (espacio `Fiado`, dimensión `service`); en local es un doble que no publica nada. Se cuentan pagos saldados por origen, pagos tardíos aplicados, excepciones por motivo, solicitudes del día de pago enviadas y fallidas, respuestas 4xx y 429 de las rutas públicas, latencia y errores de cada llamada a pey, y respuestas 5xx del webhook. El proceso del día de pago publica además, en cada ejecución, cuántos casos de «Por revisar» llevan más de un día abiertos.

Cinco alarmas de CloudWatch avisan a un tema de SNS sin suscriptores (se suscribe a mano después del despliegue): errores de la Lambda del webhook, 5xx del webhook, errores del proceso del día de pago, mensajes en su cola de fallos y casos sin resolver por más de un día. Faltar datos no dispara ninguna.

## Seguridad, datos personales y costos

| Tema | Medida |
| --- | --- |
| Llave de pey y secreto del webhook | En Parameter Store de AWS, cifrados. Se cargan a mano una vez; no pasan por el repositorio ni por CDK. |
| Ruta del webhook | Firma obligatoria. Rechazo sin procesar si falla. Límite de tamaño y de frecuencia en API Gateway. |
| Permisos por rol | Se deciden en la Lambda con el grupo del token. Las respuestas del empleado se filtran en el servidor. |
| Datos de clientes | Solo nombre y celular. Consentimiento registrado con fecha. Aviso de privacidad propio visible en la aplicación. |
| Registros | Sin celulares completos ni cuerpos de webhook en los registros. Se guardan identificadores. |
| Demo y video | Datos ficticios. Una cuenta de demostración para el jurado, separada del negocio piloto. |
| Borrado | El dueño puede eliminar un cliente sin deudas abiertas. |

Sobre costos: el diseño usa solo servicios que cobran por uso y evita los que cobran por hora, como redes privadas con salida a internet o bases de datos siempre encendidas. A la escala de una demo el gasto esperado es mínimo, pero la cifra depende de la cuenta y de su capa gratuita; conviene activar una alerta de presupuesto desde el primer día.

## Plan de construcción

Seis hitos, alineados con el cierre de postulación del 10 de diciembre y la entrega del 12. Cada uno termina con algo que se puede demostrar.

| Hito | Fecha objetivo | Qué se construye | Criterio de aceptación |
| --- | --- | --- | --- |
| 0. Cimientos | Domingo 6 | Cuenta de AWS preparada para CDK, repositorio con las tres carpetas, los cuatro stacks vacíos desplegados, CLABE registrada en pey | `cdk deploy` termina sin errores y el sitio vacío abre por HTTPS. |
| 1. Primer cobro real | Lunes 7 | Cliente de pey, ruta del webhook con verificación de firma, registro de entregas | Un QR de monto mínimo se paga desde una app bancaria y el webhook queda guardado una sola vez. |
| 2. Dominio del fiado | Martes 8 | Clientes, deudas, cobros por los tres canales, transacción que salda | Anotar, cobrar y saldar funciona de punta a punta por la API. Pruebas unitarias del dominio en verde. |
| 3. Pantallas y roles | Miércoles 9 | Inicio de sesión, vista de empleado, vista de dueño, aviso en mostrador | Dos dispositivos: el empleado ve "pagado" segundos después del pago y no ve montos acumulados. |
| 4. Casos límite | Jueves 10 | Bandeja de excepciones, vigencias, doble toque, avisos repetidos | Los casos de la tabla de excepciones se reproducen y se resuelven sin intervención manual en la base. |
| 5. Piloto y entrega | Viernes 11 y sábado 12 | Prueba con el negocio, cuenta de demostración, video, descripción e instrucciones | Demo pública accesible, video de menos de tres minutos con un cobro completo. |

La postulación se envía el miércoles 9, sin esperar al cierre.

Si el tiempo aprieta, este es el orden para recortar: primero el link de pago, después la vista de corte del dueño y al final la solicitud al celular. El QR con webhook y los dos roles son el mínimo que sostiene la propuesta.

## Pendientes por verificar

- [ ] Cómo se registra la dirección del webhook y dónde se obtiene su secreto. Está en el tutorial [Configurar webhooks](https://docs.pey.mx/docs/tutorials/getting-started/set-up-webhooks/), que no se leyó aquí.
- [ ] Política de reintentos de pey y tiempo máximo de respuesta. La documentación revisada no los menciona.
- [ ] Nombre y campos del evento de link de pago.
- [ ] Si el `transactionId` que devuelve `POST /codi/pn` es el mismo que llega en el webhook.
- [ ] Vigencia máxima de una solicitud al celular.
- [ ] Si los bancos de prueba aceptan cobros de un centavo.
- [ ] Versiones vigentes de AWS CDK, del runtime de Python en Lambda y de Next.js, consultadas en su documentación al momento de implementar.

## Prompt de arranque para Claude Code

```text
Vamos a construir "Fiado", una libreta de fiado con cobro CoDi para el
Hackatón México 2026. La especificación completa está en docs/arquitectura.md
(pégala ahí antes de empezar). Léela entera antes de escribir código.

Restricciones que no se negocian:
- Todo se despliega con AWS CDK (en TypeScript).
- La API son funciones Lambda en Python detrás de API Gateway.
- Los datos viven en DynamoDB, en una sola tabla.
- La aplicación web es Next.js con TypeScript, exportada como sitio estático
  a S3 y CloudFront.
- Arquitectura limpia en services/: domain sin dependencias, application con
  puertos, infrastructure con adaptadores, entrypoints con los handlers.
- Conventional Commits.
- Nunca escribas llaves, secretos ni datos personales reales en el código,
  en las pruebas ni en los commits. Usa datos ficticios.
- Los montos se manejan en centavos como enteros.

Antes de usar cualquier librería o servicio (AWS CDK, Powertools, boto3,
Standard Webhooks, Next.js, Cognito), consulta su documentación actual con
Context7. No asumas versiones ni firmas de memoria.

La API de pey está en https://docs.pey.mx/openapi.json. No hay ambiente de
pruebas: el cliente de pey debe poder sustituirse por un doble en las pruebas,
y las llamadas reales solo ocurren en el entorno desplegado.

Trabaja por hitos y detente al terminar cada uno para que yo lo revise:
0. Estructura del repositorio y cuatro stacks vacíos que despliegan.
1. Cliente de pey, ruta POST /webhooks/pey con verificación de firma e
   idempotencia por webhook-id y por transactionId.
2. Dominio: clientes, deudas, cobros y la transacción que salda, con pruebas
   unitarias que cubran los casos de la tabla de excepciones.
3. Aplicación web: inicio de sesión, vista de empleado, vista de dueño y
   aviso en mostrador.
4. Bandeja de excepciones y vigencias.

Empieza por el hito 0. Antes de escribir, dime qué dudas tienes de la
especificación y qué puntos de "Pendientes por verificar" bloquean el hito.
```

Para usar el prompt, copia el contenido de esta pestaña a `docs/arquitectura.md` en el repositorio. Las pestañas de investigación y de propuestas no hacen falta para implementar.
