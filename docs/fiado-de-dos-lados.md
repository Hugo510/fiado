# Fiado de dos lados: especificación

Cinco funciones que convierten la libreta del tendero en una cuenta compartida con su cliente: **Mi cuenta**, **pagar desde su celular**, **abonos**, **día de pago** y **comprobante verificado**. Este documento es la referencia para implementarlas completas. Parte del código que hoy está en `main` del repositorio `Hugo510/fiado`.

Autor: equipo AMIR. Las resoluciones tomadas al revisar esta especificación contra el código están en la sección 19; donde contradecían el texto original, el texto ya quedó corregido y lo señala con «(19.n)».

## 1. Alcance

| Función | Qué entrega |
| --- | --- |
| Mi cuenta | El cliente abre un enlace personal, sin cuenta ni contraseña, y ve su saldo, sus notas y sus pagos en esa tienda. |
| Pagar desde su celular | Desde ese enlace paga todo o una parte con CoDi: solicitud a su celular o código para otro teléfono. |
| Abonos | Un cobro puede ser por cualquier cantidad hasta el saldo. Se aplica primero a lo más viejo. |
| Día de pago | Cada cliente puede tener un día fijo. Ese día el tendero lo ve en su lista y, con permiso del cliente, sale la solicitud de cobro a su celular. |
| Comprobante verificado | Todo pago confirmado por pey genera un comprobante con folio, que cualquiera puede comprobar en vivo. |

Fuera de alcance: intereses o cargos por atraso, límites de fiado, rachas, personas autorizadas, mensajes por WhatsApp o SMS enviados por la app, saldo a favor y disputas de notas por parte del cliente.

## 2. Reglas que no cambian

1. **El dinero nunca pasa por Fiado.** Cada pago llega por CoDi directo a la cuenta del negocio. La app solo lleva la cuenta.
2. **Solo pey confirma un pago.** Una nota baja únicamente con el aviso firmado de pey o con la consulta de respaldo. Nunca con una captura ni con la palabra de alguien.
3. **Cada peso confirmado tiene destino.** Se aplica a notas del cliente o queda en la bandeja «Por revisar». Ningún pago se descarta.
4. **Un peso no se cobra dos veces.** Lo que un cobro vigente ya apartó no puede entrar en otro cobro.
5. **Sin cargos.** No hay intereses, comisiones ni penalizaciones.
6. **Lo mínimo del cliente.** Nombre y celular, con consentimiento. El enlace muestra solo lo suyo en esa tienda.
7. **Montos en centavos enteros** y horas en segundos Unix; la zona horaria del negocio solo se usa para mostrar y para el día de pago.

## 3. Recorridos de punta a punta

**A. El cliente entra a su cuenta.** El tendero abre al cliente, toca «Compartir su cuenta» y el cliente escanea el código en el mostrador o recibe el enlace por el WhatsApp del tendero. El cliente ve saldo, notas y pagos.

**B. Abono en el mostrador.** El tendero toca «Cobrar», elige «Solo una parte», teclea $100 y muestra el código. El cliente paga desde su banco. Llega el aviso, la nota más vieja baja $100 y ambos ven el comprobante.

**C. Pago desde casa.** El cliente abre su enlace, toca «Pagar», elige todo u otra cantidad y «Pagar con CoDi en este celular». Le llega la solicitud a la app de su banco, la acepta, y la página cambia sola a «Pagado» con su comprobante. En el mostrador aparece «Lupita pagó $100 desde su celular».

**D. Día de pago.** Lupita fijó «los viernes» y aceptó que le manden el cobro. El viernes a las 10:00 sale la solicitud por su saldo disponible. Si no paga, hay un segundo intento a las 18:00 y ninguno más hasta el siguiente viernes. El tendero ve todo en «Hoy cobran».

**E. Comprobar un comprobante.** Alguien enseña una captura de pago. El tendero escribe el folio en «Buscar comprobante» o escanea su código con la cámara de su teléfono, que abre la página pública de comprobación (la app no trae lector de códigos propio, 19.23). La app responde en vivo si existe y por cuánto.

## 4. Abonos: de notas completas a saldo con asignaciones

Hoy un cobro cubre notas completas por el monto exacto. Para permitir abonos, el cobro pasa a ser **una cantidad apartada sobre notas concretas**.

### 4.1 Nota (deuda)

- Campos nuevos: `paidCents` (pagado) y `reservedCents` (apartado por cobros vigentes), ambos en 0 al crear.
- Derivados: `remaining = amount − paid − forgiven` y `available = remaining − reserved` (19.4).
- Estados guardados: `OPEN`, `PAID` (cuando `paid = amount`), `CANCELLED` y `FORGIVEN` (19.4). «En cobro» deja de ser un estado: es `reserved > 0`.
- Sin lectura compatible: la tabla local se recrea (`npm run db:reset`) y el estado `CHARGING` deja de existir en el código (19.6).
- Cancelar una nota solo se permite con `paid = 0` y `reserved = 0`.
- **Perdonar el resto** (solo dueño): cierra una nota con pago parcial, guarda `forgivenCents`, quién y cuándo, y baja el saldo. Exige `reserved = 0` y deja la nota en `FORGIVEN`, no en `PAID`. Lo perdonado no cuenta como cobrado ni genera comprobante (19.4).

### 4.2 Cliente

- `balanceCents` sigue siendo la suma de lo que falta de sus notas.
- Nuevo `reservedCents`: suma de lo apartado. `availableCents = balance − reserved` es lo que se puede cobrar ahora.

### 4.3 Cobro

- Campos nuevos: `allocations` (lista de nota y centavos, máximo 20), `origin` (`COUNTER`, `CUSTOMER` o `PAYDAY`) y `kind` (`FULL` si cubre todo lo disponible al crearse, `PARTIAL` si no).
- Se crea de dos formas: con `debtIds` (compatibilidad: aparta todo lo disponible de esas notas) o con `customerId` y `amountCents` (aparta primero de la nota más vieja).
- Monto mínimo de un abono: `minPartialCents`, configurable, $10.00 por defecto. Pagar todo lo disponible no tiene mínimo.
- Monto máximo: lo disponible del cliente y el tope de pey para solicitudes al celular ($1,000,000.00).
- Si las notas necesarias pasan de 20, el cobro cubre las 20 más viejas y la respuesta lo indica.

### 4.4 Transacciones

| Operación | Qué escribe, en una sola transacción |
| --- | --- |
| Apartar | Por cada asignación, `reserved += c` con la condición `amount − paid − reserved ≥ c`. Cliente `reserved += total`. Alta del cobro y de su clave de idempotencia. Si el cobro lo inicia el cliente, `customerChargeId` del cliente con la condición de que esté vacío (19.11). |
| Saldar | Alta del pago si no existe. Por cada asignación, `paid += c`, `reserved −= c` y `PAID` si se completó. Cliente `balance −= total`, `reserved −= total`. Cobro a `PAID`. Alta del comprobante y de su folio. Evento de mostrador. Borra `customerChargeId` si era ese cobro. |
| Soltar (vence o se cancela) | Por cada asignación, `reserved −= c`. Cliente `reserved −= total`. Cobro a `EXPIRED` o `CANCELLED`. Borra `customerChargeId` si era ese cobro. |

Si una condición falla por una escritura simultánea, se vuelve a leer y se reintenta hasta 3 veces. Después de cada prueba de integración se comprueba el invariante: `balance` del cliente = suma de `remaining` de sus notas, y `reserved` del cliente = suma de `reserved` de sus notas = suma de cobros pendientes.

## 5. Qué pasa con cada pago

La decisión central se amplía. Los pagos repetidos (mismo `transactionId`) se siguen descartando antes de llegar aquí.

| Situación | Resultado |
| --- | --- |
| Cobro pendiente y vigente, monto exacto | Se salda con sus asignaciones. Comprobante normal. |
| Cobro ya vencido que el barrido aún no soltó, monto exacto | Se salda con sus asignaciones en una transacción. Comprobante marcado «recibido fuera de tiempo» (19.3). |
| Cobro vencido o cancelado, cliente conocido, y su saldo disponible alcanza | **Pago tardío:** se aplica a sus notas, de la más vieja a la más nueva, por el monto recibido. Comprobante marcado «recibido fuera de tiempo». |
| Segundo pago de un cobro ya pagado, y el saldo disponible del cliente alcanza | **Pago adicional:** igual que el pago tardío. |
| Pago tardío o adicional y el saldo disponible no alcanza | Excepción `OVERPAYMENT`. No toca notas. El dueño decide qué hacer con su cliente. |
| Monto distinto al del cobro, vigente o vencido | Excepción `AMOUNT_MISMATCH`, como hoy. Gana sobre el pago tardío (19.15). |
| Pago tardío o adicional que necesitaría más de 20 notas | Queda en «Por revisar» (19.15). |
| Sin cobro localizable | Excepción `NO_ACTIVE_CHARGE`, como hoy. |
| Llave de pey o negocio ajenos, evento mal formado | Sus excepciones actuales. |

La aplicación de un pago tardío o adicional es todo o nada: no se reparte una parte a notas y otra a excepción. El pago tardío, el pago adicional y `OVERPAYMENT` se entregan en el paso 2, junto con los comprobantes; en el paso 1 esos pagos siguen yendo a «Por revisar» como hoy (19.7).

## 6. Mi cuenta: el enlace del cliente

### 6.1 El enlace

- Forma: `https://<sitio>/mi-cuenta/#t=<token>`. El token va en el fragmento, que el navegador no envía al servidor ni aparece en registros ni en el encabezado Referer.
- Token: `<customerId>.<versión>.<firma>`, donde la firma es HMAC-SHA256 de `cuenta|<storeId>|<customerId>|<versión>` con una llave propia guardada en el almacén de secretos, en base64url completo.
- No se guarda ningún token: el servidor lo puede volver a calcular para que el tendero lo comparta cuantas veces quiera sin invalidar el anterior.
- **Anular:** subir `linkVersion` del cliente. El enlace viejo deja de servir al instante. **Desactivar:** `linkEnabled = false`.
- **Caducidad por desuso:** 180 días (configurable) contados desde lo más reciente entre la creación del cliente, la última vez que el tendero compartió el enlace y la última apertura. Compartir revive un enlace caducado (19.13). `linkLastSeenDay` se actualiza como mucho una vez al día.
- El dueño puede apagar Mi cuenta para todo el negocio (`publicAccountEnabled`).

### 6.2 Qué ve y qué no ve el cliente

| Ve | No ve |
| --- | --- |
| Nombre del negocio y su propio nombre de pila | Su celular completo (solo los últimos 4 dígitos) |
| Saldo, lo disponible para pagar y cobros en curso | Otros clientes |
| Sus notas abiertas: concepto, fecha, monto y lo que falta | Quién de la tienda anotó cada cosa |
| Sus últimos 20 pagos con folio | Notas canceladas |
| Su día de pago y si tiene activado el cobro a su celular | Datos de la cuenta bancaria del negocio |

### 6.3 Qué puede hacer

Ver, pagar (sección 7), fijar o quitar su día de pago y activar o desactivar el cobro automático a su celular (sección 8), y abrir sus comprobantes (sección 9). No puede crear, editar ni cancelar notas.

### 6.4 Seguridad del acceso público

- La verificación compara la firma en tiempo constante **antes de leer la base de datos** (19.18) y después revisa versión, estado del enlace, caducidad y el interruptor del negocio.
- **Una sola respuesta para todo enlace que no sirve:** 404 `LINK_INVALID`, sin distinguir si es falso, anulado o caducado.
- Límites por cliente, con contadores que caducan solos: 60 lecturas por minuto; 5 cobros nuevos cada 10 minutos y 20 al día; 10 verificaciones cada 10 minutos. Al pasarlos, 429 con el tiempo de espera.
- Límite por ruta en API Gateway para todo `/public`, y función Lambda separada con su propia concurrencia para que un abuso no afecte al personal de la tienda. Riesgo conocido y aceptado (19.18): el límite por ruta es común a todos los clientes, así que un abuso sostenido puede dejar sin Mi cuenta a los demás durante ese rato; nunca afecta a la tienda.
- Respuestas públicas con `Cache-Control: no-store`. La página lleva `noindex`, política de Referer `no-referrer`, ningún script de terceros y ninguna analítica.
- El service worker nunca guarda respuestas de `/public`.
- La solicitud de cobro solo sale al celular registrado del cliente. La página pública no acepta otro número.
- En registros nunca aparecen tokens, celulares ni nombres; solo identificadores internos.

## 7. Pagar desde su celular

### 7.1 Opciones

| Opción | Canal | Cuándo |
| --- | --- | --- |
| Pagar con CoDi en este celular | Solicitud al celular (`PUSH`) | Opción principal. Dice a qué terminación de celular llega. |
| Pagar desde otro celular | Código (`QR`) | Cuando paga alguien más o su banco está en otro teléfono. |
| Link de pago | `LINK` | Apagado por defecto en la página del cliente: la documentación de pey muestra que el link también admite tarjeta y no explica comisiones. |

Monto: «Todo» (lo disponible) u «Otra cantidad», entre el mínimo de abono y lo disponible.

### 7.2 Estados de la pantalla

1. **Elegir** monto y forma de pago.
2. **Creando** el cobro (botón deshabilitado, sin doble envío: cada intento lleva su clave de idempotencia).
3. **Esperando** el pago, con cuenta regresiva. Consulta el estado cada 3 segundos durante 2 minutos y luego cada 10, se detiene al vencer y se reanuda al volver a la pestaña. Botón «Ya pagué, revisar» que usa la consulta de respaldo.
4. **Pagado:** comprobante.
5. **Venció:** explicación y «Intentar de nuevo».
6. **No se pudo:** mensaje claro y, si falló la solicitud al celular, ofrecer el código.

### 7.3 Reglas

- Un solo cobro pendiente iniciado por el cliente a la vez; lo garantiza el campo `customerChargeId` del cliente (19.11). Pedir el mismo monto y canal devuelve el que ya existe; pedir otro distinto responde 409 `CHARGE_PENDING` con el cobro en curso y la opción de cancelarlo.
- Cancelar suelta lo apartado. Si después llega ese pago, aplica la regla de pago tardío.
- Vigencia: 10 minutos para ambos canales.
- Si lo disponible es $0 porque el tendero tiene un cobro en curso, la página lo dice y muestra su estado.
- El concepto que ve el cliente en su banco no lleva su nombre ni su celular.

## 8. Día de pago

### 8.1 Configuración por cliente

- Frecuencia: cada semana (día de la semana), cada quincena (días 15 y último del mes) o cada mes (día 1 a 28, o último).
- Lo puede fijar el tendero desde el detalle del cliente o el cliente desde Mi cuenta. Se guarda quién y cuándo. Un día de pago fijado hoy empieza en la siguiente fecha (19.16).
- **Cobro automático a su celular:** apagado por defecto. Se enciende solo con consentimiento: el cliente lo activa en Mi cuenta, o el tendero confirma «El cliente me lo autorizó». El cliente lo puede apagar cuando quiera.
- Sin cobro automático, el día de pago solo aparece en la lista del tendero y en la página del cliente.

### 8.2 Configuración del negocio (solo dueño)

Zona horaria (America/Mexico\_City), hora del primer intento (10:00), hora del segundo (18:00) y vigencia de la solicitud automática (`paydayPushValiditySeconds`, 600 por defecto, 19.10). El horario de silencio es una constante del código (19.19).

### 8.3 Cómo corre

- Cada cliente con día de pago guarda `nextDueDate`. El índice GSI1 los ordena por fecha en una sola partición (`PAYDAY` / `<fecha>#<clienteId>`, 19.2), así que el proceso lee solo a quienes les toca hoy o quedaron atrasados, sin recorrer la tabla.
- Un proceso programado corre cada 15 minutos. Para cada cliente de hoy envía la solicitud si se cumple todo: ya pasó la hora configurada, no es horario de silencio (21:00 a 8:00), tiene saldo disponible, tiene el cobro automático activo, lleva menos de 2 intentos hoy, no tiene un cobro de día de pago pendiente y no ha pagado hoy.
- El monto es todo lo disponible en ese momento.
- Cada intento se registra en un renglón por cliente y fecha con escritura condicional, así dos ejecuciones simultáneas nunca mandan dos solicitudes.
- **Máximo 2 solicitudes automáticas por día de pago** y ninguna más hasta el siguiente.
- Si pey responde con límite de llamadas, el proceso se detiene y continúa en la siguiente ejecución sin gastar el intento. Si pey rechaza la solicitud de ese cliente, se marca «No se pudo mandar» y no se reintenta ese día.
- Al día siguiente, `nextDueDate` avanza a la próxima fecha. Si el proceso estuvo caído, las fechas pasadas avanzan sin enviar nada.
- Procesa por lotes con paginación y deja para la siguiente ejecución lo que no alcanzó.

### 8.4 «Hoy cobran»

Sección en la Libreta con los clientes a los que les toca hoy y tienen saldo (sin saldo no aparecen, 19.16) y su estado: programado para las 10:00, cobro enviado, pagó, no pagó, no se pudo mandar o sin cobro automático. Acciones por cliente: mandar el cobro ahora, cobrar aquí con código y compartir un recordatorio con su enlace desde el WhatsApp del tendero.

## 9. Comprobante verificado

- Nace en la misma transacción que salda el pago. No existe forma de crear uno a mano.
- Contenido (en Mi cuenta y en la tienda): folio, fecha y hora, monto, negocio, nombre de pila del cliente, a qué notas se aplicó y cuánto, saldo que queda, canal, origen, si llegó fuera de tiempo y la clave de rastreo cuando pey la entregue.
- **Folio:** `F-` más 8 caracteres legibles, sin letras que se confundan, en dos grupos (ejemplo: `F-7K2Q-93XH`). Único por escritura condicional.
- Texto fijo: «Pago confirmado por CoDi. El dinero llegó directo a la cuenta de \<negocio>.» Sin logotipos de CoDi, pey ni Banco de México.
- **Compartir:** enlace `https://<sitio>/comprobante/#r=<token>`, que abre solo ese comprobante, y un código para escanear. El token es `<comprobanteId>.<firma>`, con la firma HMAC-SHA256 de `comprobante|<storeId>|<comprobanteId>` y la misma llave de enlaces. No lleva versión: un enlace de comprobante compartido no se puede anular, y el aviso de privacidad lo dice (19.12).
- **Comprobar:** la página pública consulta en vivo y responde «Válido» con lo mínimo (folio, fecha, monto, negocio, nombre de pila, canal y si llegó fuera de tiempo; nunca las notas ni el saldo, 19.21), o «No encontramos este comprobante. Puede ser falso.» El tendero también puede escribir el folio en «Buscar comprobante».
- Una captura de pantalla no es un comprobante: la única prueba es la consulta en vivo. La app lo dice en la pantalla de comprobación.

## 10. Modelo de datos

Misma tabla única, misma partición `STORE#<id>`. Todo acceso es una lectura por llave o una consulta acotada; ninguna función nueva recorre la tabla.

| Elemento | Llave de orden | Índice | Campos nuevos o propósito |
| --- | --- | --- | --- |
| Cliente | `CUST#<id>` | GSI1: `PAYDAY` / `<fecha>#<clienteId>` solo si tiene día de pago (19.2) | `reservedCents`, `customerChargeId` (19.11), `linkVersion`, `linkEnabled`, `linkLastSeenDay`, `payday` (frecuencia y valor), `paydaySetBy`, `autoPush`, `autoPushConsentAt`, `autoPushConsentBy`, `nextDueDate` |
| Nota | `DEBT#<id>` | GSI1 por cliente: `DEBT#…` mientras está abierta y `DEBTX#…` al cerrarse, para leer solo las abiertas | `paidCents`, `reservedCents`, `availableCents` (guardado, para la condición al apartar), `forgivenCents`, `forgivenBy`, `forgivenAt` |
| Cobro | `CHARGE#<id>` | GSI2 actual por referencia de pey; GSI1: `PENDING` / `<vigencia>#<id>` solo mientras está pendiente | `allocations`, `origin`, `kind`, `truncated` |
| Comprobante | `RCPT#<id>` | GSI1: `CUST#<id>` / `RCPT#<fecha>#<id>` | Todo lo de la sección 9 |
| Folio | `FOLIO#<folio>` |  | Apunta al comprobante; garantiza que el folio es único |
| Corrida de día de pago | `PAYRUN#<fecha>#<clienteId>` |  | Intentos, último cobro, resultado; caduca a los 90 días |
| Contador de límite | `RATE#<clienteId>#<acción>#<ventana>` |  | Cuenta de llamadas; caduca al cerrar la ventana |
| Configuración | `SETTINGS` |  | `storeName`, `timezone`, `publicAccountEnabled`, `minPartialCents`, `paydayHour`, `paydayRetryHour`, `paydayPushValiditySeconds`, `linkIdleDays` |
| Evento de mostrador | `EVT#…` actual |  | Tipos nuevos: pago desde Mi cuenta, pago de día de pago, pago tardío aplicado |

Puntos de cuidado:

- El barrido de vigencias debe leer solo los cobros pendientes por su índice. Si hoy recorre todos los cobros del negocio, se cambia en esta entrega.
- La vigencia de un cobro sigue en `validUntil`; el atributo `expiresAt` queda reservado para la caducidad automática de renglones temporales.
- Los datos de hoy son locales y de prueba: no hay migración ni lectura compatible; la tabla local se recrea con `npm run db:reset` (19.6).
- El corte lee los pagos del día por rango de llave, sin índice nuevo. El día de un pago es el día en que se registró, en la zona horaria del negocio (19.5).

## 11. API

### 11.1 Rutas del negocio (con sesión)

| Ruta | Quién | Para qué |
| --- | --- | --- |
| `POST /api/charges` | Dueño y empleado | Acepta `debtIds` o `customerId` con `amountCents`, más `channel`. Clave de idempotencia. |
| `POST /api/charges/{id}/cancel` | Dueño y empleado | Cancela un cobro pendiente y suelta lo apartado. |
| `GET /api/customers/{id}/link` | Dueño y empleado | Devuelve el enlace vigente para compartir. |
| `POST /api/customers/{id}/link/rotate` | Dueño y empleado | Anula el enlace y devuelve uno nuevo. |
| `PUT /api/customers/{id}/link` | Dueño y empleado | Activa o desactiva el enlace. |
| `PUT /api/customers/{id}/payday` | Dueño y empleado | Fija o quita el día de pago y el cobro automático con su consentimiento. |
| `POST /api/customers/{id}/payday/push` | Dueño y empleado | Manda el cobro ahora. No cuenta como intento automático. |
| `GET /api/paydays/today` | Dueño y empleado | Lista de «Hoy cobran». |
| `GET /api/customers/{id}/receipts` | Dueño y empleado | Comprobantes del cliente, paginados. |
| `GET /api/receipts/{id}` y `GET /api/receipts?folio=` | Dueño y empleado | Un comprobante, por identificador o por folio. |
| `POST /api/debts/{id}/forgive` | Solo dueño | Perdona el resto de una nota. |
| `GET` y `PUT /api/settings` | Solo dueño | Configuración del negocio. |
| `GET /api/summary` | Solo dueño | Suma lo cobrado por origen, el número de abonos y el fiado pendiente. Lee por rango de llave; deja de leer todo (19.5). |

### 11.2 Rutas públicas (con el token del enlace)

El token viaja en el encabezado `Authorization: Bearer <token>`, nunca en la dirección.

| Ruta | Para qué |
| --- | --- |
| `GET /public/account` | Todo lo que muestra Mi cuenta, en una sola llamada. |
| `POST /public/charges` | Crea el cobro del cliente: `amountCents` o `all`, y `channel` (`PUSH` o `QR`). Clave de idempotencia. |
| `GET /public/charges/{id}` | Estado del cobro; solo si es de ese cliente. |
| `POST /public/charges/{id}/verify` | Consulta de respaldo a pey. |
| `POST /public/charges/{id}/cancel` | Cancela su propio cobro pendiente. |
| `PUT /public/payday` | Fija o quita su día de pago y activa o desactiva el cobro automático. |
| `GET /public/receipts/{id}` | Uno de sus comprobantes. |
| `GET /public/receipt` | Comprueba un comprobante con el token del comprobante. Devuelve solo lo mínimo (19.21). |

Todas las respuestas usan el formato de error actual y los montos en centavos. Un recurso de otro cliente responde igual que uno inexistente.

## 12. Roles

| Acción | Dueño | Empleado | Cliente (enlace) |
| --- | --- | --- | --- |
| Anotar, cobrar, cobrar una parte | Sí | Sí | No |
| Ver saldo y disponible de cada cliente | Sí | Sí | Solo lo suyo |
| Ver el corte, el total «Por cobrar» y cualquier suma de varios clientes (19.1) | Sí | No (en la Libreta ve cuántos clientes deben) | No |
| Ver su propio saldo, notas y pagos |  |  | Sí |
| Pagar todo o una parte |  |  | Sí |
| Compartir, anular o desactivar un enlace | Sí | Sí | No |
| Fijar día de pago | Sí | Sí | El suyo |
| Activar el cobro automático | Con autorización del cliente | Con autorización del cliente | El suyo |
| Perdonar el resto de una nota | Sí | No | No |
| Resolver excepciones y configuración | Sí | No | No |

Cada cobro guarda quién lo creó: el usuario, `customer:<id>` o `system:payday`.

## 13. Pantallas

| Lado | Pantalla | Contenido |
| --- | --- | --- |
| Cliente | Mi cuenta | Saldo, botón de pagar, notas, pagos recientes y día de pago. |
| Cliente | Pagar | Monto, forma de pago, espera y resultado. |
| Cliente | Comprobante | El comprobante y su código para compartir. |
| Cliente | Enlace no válido | Mensaje único: «Pide un enlace nuevo en la tienda». |
| Público | Comprobar comprobante | «Válido» con datos, o «Puede ser falso». |
| Tendero | Detalle del cliente | Compartir su cuenta (código y enlace), día de pago, comprobantes, cobrar una parte. |
| Tendero | Cobrar | «Solo una parte» con teclado; el resto como hoy. |
| Tendero | Libreta | Sección «Hoy cobran». |
| Tendero | Pago recibido | Aviso en vivo con origen del pago y acceso al comprobante. |
| Tendero | Corte | Cobrado por origen y «Buscar comprobante» por folio. |
| Dueño | Ajustes | Mi cuenta encendida o apagada, mínimo de abono y horas del día de pago. |

Todas siguen el sistema de diseño: fondo blanco, Nunito, bordes de 2 px y botones con canto. Cada estado vacío, de carga y de error tiene su texto.

## 14. Privacidad

- Actualizar el aviso de privacidad: qué ve el cliente en su enlace, que el enlace da acceso a quien lo tenga, cómo anularlo y para qué se usa su celular.
- El consentimiento del cobro automático se guarda con fecha y con quién lo registró.
- Compartir el enlace es una acción del tendero desde su propio teléfono; la app no envía mensajes.
- Borrar clientes queda fuera de esta entrega (19.14); solo se actualiza el aviso de privacidad.

## 15. Operación y escala

- **Idempotencia:** claves en toda creación de cobro, escritura condicional del pago por `transactionId` y de cada intento de día de pago.
- **Límites:** por cliente en rutas públicas, por ruta en API Gateway y espera creciente ante el 429 de pey.
- **Registros estructurados** con nombre de evento e identificadores internos, sin datos personales.
- **Métricas:** pagos saldados por origen, pagos tardíos aplicados, excepciones por motivo, solicitudes de día de pago enviadas y fallidas, respuestas 4xx y 429 públicas, latencia y errores de pey.
- **Alarmas:** errores 5xx del webhook, fallas del proceso de día de pago y excepciones sin resolver por más de un día. Avisan a un tema de SNS sin suscriptores (19.20).
- **Infraestructura (CDK):** rutas `/public` sin autorizador de Cognito y con límite propio; función pública separada con permisos mínimos; llave de firma de enlaces como secreto nuevo; proceso programado cada 15 minutos con cola de fallos; CORS con `PUT` y restringido al origen del sitio cuando hay `webUrl`; sin él, `cdk synth` pasa con origen abierto y una advertencia visible, y el despliegue real exige `webUrl` (19.8). Esta sección autoriza tocar los stacks (19.9).
- **Local:** todo corre con el simulador. El proceso de día de pago se dispara con un comando que acepta fecha y hora simuladas. El reloj es un puerto; el reloj simulado es local, lo comparten la API y el comando, y se niega a existir dentro de Lambda (19.17). Las fechas usan `zoneinfo` (19.19).

## 16. Pruebas y criterios de aceptación

### 16.1 Pruebas

- **Dominio:** reparto de un abono entre notas, mínimos y máximos, cálculo de la siguiente fecha (fin de mes, febrero, quincena), firma y verificación de enlaces.
- **Integración con DynamoDB Local:** apartar, saldar y soltar; dos cobros que compiten por el mismo saldo; pago que llega mientras el cobro vence; pago tardío y adicional; el invariante de saldos después de cada caso.
- **Simulador de pey:** rechazo de la solicitud al celular, límite de llamadas, webhook duplicado, segundo pago del mismo código.
- **De punta a punta, con dos navegadores (tendero y cliente):** los cinco recorridos de la sección 3. Las pruebas con dos navegadores existen desde el paso 1; cada recorrido se entrega en el paso que lo completa (19.22).
- **Seguridad:** enlace falso, anulado, caducado y de otro cliente responden lo mismo; los límites cortan; ninguna respuesta pública se guarda en caché; ningún registro contiene token, celular ni nombre.
- **Accesibilidad:** revisión automática de las pantallas nuevas y recorrido con teclado.

### 16.2 Se considera terminado cuando

- [ ] Un abono de $100 sobre notas de $80 y $120 deja la primera pagada y la segunda con $100 por pagar.
- [ ] Dos cobros simultáneos nunca apartan más que el saldo disponible.
- [ ] Un pago que llega después de vencer el cobro se aplica al cliente si su saldo alcanza, y si no, queda en «Por revisar».
- [ ] El cliente abre su enlace en un teléfono sin sesión y ve solo lo suyo.
- [ ] Anular el enlace lo deja sin acceso al instante.
- [ ] El cliente paga una parte desde su celular y su página cambia a «Pagado» sin recargar.
- [ ] El mostrador muestra el pago del cliente en menos de 5 segundos tras el aviso de pey.
- [ ] En su día de pago salen como máximo 2 solicitudes automáticas, nunca en horario de silencio y nunca sin consentimiento.
- [ ] Dos ejecuciones simultáneas del proceso mandan una sola solicitud.
- [ ] Todo pago saldado tiene comprobante con folio único, y un folio inventado responde «Puede ser falso».
- [ ] El corte del día cuadra con la suma de los comprobantes del día.
- [ ] CI en verde, con `cdk synth` y las pruebas de paridad entre local e infraestructura.

## 17. Orden de entrega

1. **Abonos:** modelo de asignaciones, transacciones, cobrar una parte, cancelar un cobro y perdonar el resto. Barrido de vigencias por el índice de pendientes.
2. **Comprobantes:** alta al saldar, folio, pantallas y búsqueda. Pago tardío, pago adicional y `OVERPAYMENT` (19.7). Corte por rango de llave (19.5).
3. **Mi cuenta:** enlace firmado, rutas públicas de lectura, pantalla del cliente y compartir desde el tendero.
4. **Pagar desde su celular:** cobros del cliente, límites y aviso en el mostrador.
5. **Día de pago:** configuración, proceso programado y «Hoy cobran».
6. **Cierre:** recorridos de punta a punta, seguridad, accesibilidad, métricas e infraestructura.

Cada paso es un PR con sus pruebas, que deja `main` funcionando.

## 18. Pendientes por verificar con pey real

- [ ] Vigencia máxima de una solicitud al celular. Define cuánto dura el cobro del día de pago; la documentación solo da el mínimo (360 segundos).
- [ ] Qué error devuelve pey cuando el celular no tiene CoDi activo.
- [ ] Si una solicitud al celular puede pagarse después de vencer.
- [ ] Si el mismo código puede pagarse dos veces dentro de su vigencia, como indica la documentación.
- [ ] Si la clave de rastreo llega en el aviso del pago.
- [ ] Si el link de pago permite desactivar la tarjeta. Mientras no se sepa, sigue apagado en la página del cliente.

## 19. Resoluciones

Decisiones tomadas el 2026-12-07 al comparar esta especificación con el código, antes del primer PR. Mandan sobre cualquier texto anterior que las contradiga; las secciones afectadas ya están corregidas.

1. **Qué ve el empleado.** Ve el saldo y lo disponible de cada cliente. El corte, el total «Por cobrar» y cualquier suma de varios clientes son solo del dueño; en la Libreta el empleado ve cuántos clientes deben. `docs/arquitectura.md` se actualiza con esto.
2. **Índice del día de pago.** Una sola partición `PAYDAY` en GSI1, con orden `<fecha>#<clienteId>`. Los atrasados avanzan a su siguiente fecha sin enviar nada.
3. **Cobro vencido que aún no se soltó.** Si llega su pago por el monto exacto, se salda con sus asignaciones en una transacción y el comprobante dice «recibido fuera de tiempo».
4. **Perdonar el resto.** `remaining = amount − paid − forgiven`. Exige `reserved = 0`. La nota queda en `FORGIVEN`, no en `PAID`. Lo perdonado no cuenta como cobrado ni genera comprobante.
5. **Corte.** Por rango de llave, sin índice nuevo. El día de un pago es el día en que se registró, en la zona horaria del negocio. `GET /api/summary` deja de leer todo.
6. **Datos locales.** La tabla local se recrea en el paso 1 y se elimina la lectura compatible de `CHARGING`.
7. **Pago tardío, pago adicional y `OVERPAYMENT`.** Pasan al paso 2, con los comprobantes. En el paso 1 esos pagos siguen yendo a «Por revisar» como hoy.
8. **CORS.** Se agrega `PUT`. El origen es el del sitio cuando hay `webUrl`; sin él, `cdk synth` pasa con origen abierto y una advertencia visible. El README dice que el despliegue real exige `webUrl`.
9. **Stacks.** La sección 15 autoriza tocar los stacks de CDK.
10. **Vigencia de la solicitud automática.** `paydayPushValiditySeconds` vale 600 por defecto y es configurable.
11. **Un cobro del cliente a la vez.** Campo `customerChargeId` en el cliente, con condición al apartar y borrado al saldar o soltar.
12. **Enlace del comprobante.** `<comprobanteId>.<firma>` sobre `comprobante|<storeId>|<comprobanteId>`. No lleva versión, así que no se puede anular; el aviso de privacidad lo dice.
13. **Caducidad del enlace de la cuenta.** 180 días desde lo más reciente entre la creación, la última vez que se compartió y la última apertura. Compartir revive un enlace caducado.
14. **Borrar clientes.** Fuera de esta entrega. Solo se actualiza el aviso de privacidad.
15. **Prioridades entre excepciones.** Un cobro vencido con monto distinto es `AMOUNT_MISMATCH`. Un pago tardío que necesitaría más de 20 notas va a «Por revisar».
16. **Día de pago.** Fijado hoy, empieza en la siguiente fecha. Un cliente sin saldo no aparece en «Hoy cobran».
17. **Reloj.** El reloj simulado es local y compartido entre la API y el comando del día de pago, y se niega a existir dentro de Lambda.
18. **Límite por ruta de `/public`.** Riesgo conocido y aceptado. La firma se verifica antes de leer la base de datos y el riesgo queda documentado en la sección 6.4.
19. **Fechas.** `zoneinfo`. Se confirma con la documentación si la capa de Lambda necesita `tzdata` además de Windows. El horario de silencio es una constante.
20. **Alarmas.** Tema de SNS sin suscriptores.
21. **Comprobación pública.** Lo mínimo: folio, fecha, monto, negocio, nombre de pila, canal y «fuera de tiempo». Las notas aplicadas y el saldo restante solo se ven en Mi cuenta y en la tienda.
22. **Dos navegadores.** Desde el paso 1; cada recorrido se entrega en el paso que lo completa.
23. **Lector de códigos.** La app no trae uno propio.

Además: el barrido de vigencias pasa al índice de pendientes en el paso 1.

Notas de implementación que no cambian ninguna regla:

- La nota guarda `availableCents` además de los campos de la sección 4.1, porque una condición de DynamoDB no puede hacer la resta `amount − paid − forgiven − reserved`. Se escribe en la misma transacción que los demás y el verificador del invariante comprueba que coincide.
- Desde el paso 3 existe el renglón `SETTINGS`. Guarda lo que el dueño cambia en Ajustes (`publicAccountEnabled`, `minPartialCents`, `linkIdleDays`); lo que no está guardado, y además `storeName` y `timezone`, salen de la configuración de la instalación (`MIN_PARTIAL_CENTS`, `STORE_NAME`, `STORE_TIMEZONE`).
- La última vez que el tendero compartió el enlace se guarda en `linkSharedAt`, junto a `linkLastSeenDay`. Pedir el enlace (`GET /api/customers/{id}/link`) cuenta como compartirlo.
- La API devuelve el token y la ruta (`/mi-cuenta/#t=…`); la dirección completa la arma el sitio con su propio origen, así el enlace funciona igual en local y desplegado.
- El límite de lecturas cuenta solo enlaces vigentes, para que quien conserve un enlace anulado no gaste el límite del cliente. La comprobación pública de un comprobante lleva su propio contador por comprobante (60 por minuto).
- La llave de enlaces vive en Parameter Store, igual que los demás secretos: se genera al azar y se crea a mano antes de desplegar, sin que nadie necesite leerla. En local sale de `LINK_SIGNING_KEY`.
- Desde el paso 4 Mi cuenta suelta los cobros vencidos (un lote acotado, por el índice de pendientes) antes de decir cuánto se puede pagar. En el paso 3 solo leía.
- Paso 4: el aviso de mostrador del pago hecho desde Mi cuenta conserva el tipo `CHARGE_PAID` y se distingue por `origin: CUSTOMER`; la pantalla dice «pagó … desde su celular».
- Paso 4: repetir el mismo cobro (mismo monto y canal, o «todo» por el mismo canal) devuelve el que está en curso y no gasta el límite de cobros nuevos. El límite diario usa ventanas fijas de 24 horas en UTC, no el día del negocio.
- Paso 4: el cliente puede consultar y revisar cualquier cobro suyo, pero solo cancela los que él creó; uno de la tienda responde 409 `STORE_CHARGE`.
- Paso 4: no se sabe cómo responde pey cuando el banco rechaza la solicitud al celular (pendiente de la sección 18). El simulador lo representa con un error 422 al crearla; cualquier error de pey al crear el cobro suelta lo apartado y la pantalla ofrece el código QR.
- Paso 5: el consentimiento del cobro automático guarda quién lo dio (`autoPushConsentBy`: el usuario de la tienda o `customer:<id>`) y cuándo. Apagarlo y volver a encenderlo desde la tienda pide confirmarlo otra vez. Quitar el día de pago apaga el cobro automático.
- Paso 5: «mandar el cobro ahora» solo aplica a quien le toca hoy, no cuenta como intento automático y, si ya hay un cobro de día de pago pendiente, devuelve ese. Usa la vigencia normal de una solicitud al celular.
- Paso 5: en «Hoy cobran» sigue apareciendo quien ya pagó hoy aunque su saldo quede en cero, para que el tendero lo vea; quien no tiene saldo y no pagó hoy no aparece (19.16). «No pagó» es quien ya gastó sus dos intentos y sigue debiendo.
- Paso 5: «pagó hoy» se decide con su comprobante más reciente (el día en que se registró, zona del negocio), sea cual sea el origen del cobro.
- Paso 5: cambiar la frecuencia o el día recalcula la siguiente fecha desde mañana; guardar lo mismo conserva la fecha que ya tenía.
- Paso 5: el aviso de mostrador del pago de un cobro automático conserva el tipo `CHARGE_PAID` con `origin: PAYDAY`; la pantalla dice «pagó … en su día de pago».
- Paso 5: el proceso programado usa EventBridge Scheduler con una cola SQS de fallos. La función se invoca de forma asíncrona, así que la cola recibe tanto lo que el programador no pudo entregar como lo que la función no pudo procesar tras un reintento.
- Paso 5: el límite de llamadas de pey y su respuesta cuando rechaza una solicitud siguen pendientes de la prueba real (sección 18). El proceso trata un 429 como límite y cualquier otro error al crear la solicitud como rechazo de ese cliente.
- Paso 6: las métricas se escriben en el registro con el formato EMF de CloudWatch (Powertools), sin llamadas extra a AWS. Powertools agrega siempre la dimensión `service`; las alarmas la usan.
- Paso 6: «excepciones sin resolver por más de un día» la publica el proceso del día de pago cada 15 minutos, contando por un índice disperso de casos abiertos (`EXCOPEN`). Los casos creados antes de este paso no están en ese índice: en local se recrea la tabla.
- Paso 6: las alarmas son cinco y todas avisan al mismo tema de SNS, sin suscriptores (19.20). «Errores 5xx del webhook» se vigila de dos formas: errores de la Lambda y la métrica propia de respuestas 5xx.
- Paso 6: `storeTimezone` y `minPartialCents` pasan a ser contexto de CDK con sus valores por defecto; los pendientes de la sección 18 siguen sin resolverse y como configuración.
- Paso 6: la revisión automática de accesibilidad usa axe-core con las reglas WCAG 2.1 A y AA. Corrigió un botón cuyo nombre accesible no contenía su texto visible («Cancelar nota»). No sustituye a la prueba con lector de pantalla, que no se hizo.
- Paso 6: «enlace caducado» se prueba moviendo el reloj simulado más de 180 días; los límites se prueban en local con los contadores de la tabla. El límite por ruta de API Gateway no existe en local y solo se comprueba en la plantilla.
- Pulido tras la revisión de capturas: no se agrega un índice de cobros por cliente. El proceso programado de cada 15 minutos vence primero los cobros caducados de todo el negocio (por el índice de pendientes, en lotes); las rutas públicas solo vencen los del cliente del enlace.
- Pulido: «Crear un link de pago» pasa a ser un ajuste del dueño (`paymentLinkEnabled`), apagado por defecto también en el mostrador, hasta resolver el pendiente de la sección 18 sobre la tarjeta.
- Pulido: «Hoy cobran» dice el intento y la hora («Cobro enviado · 10:00», «Segundo cobro enviado · 18:00», «Pagó a las 10:14»). La API agrega `attempts`, `sentAt` y `paidAt` a cada fila; un cobro mandado a mano no cuenta como intento.
- Pulido: el comprobante se redacta según quién lo lee: la tienda («a su celular»), el cliente («a tu celular») y la comprobación pública, que no supone quién la abre («al celular»).
