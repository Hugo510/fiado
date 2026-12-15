# Segunda entrega: jurado, bocina, tablero y notas en duda

Cuatro funciones sobre lo que ya está en `main`: **tienda de demostración para el jurado**, **bocina de cobros**, **fiado en la calle** y **«No reconozco esta nota»**. Siguen vigentes las reglas de la pestaña «Fiado de dos lados»: el dinero nunca pasa por Fiado, solo pey confirma un pago, sin cargos, lo mínimo del cliente y montos en centavos.

## 1. Tienda de demostración para el jurado

Las reglas piden una demo pública y, si hay inicio de sesión, credenciales de prueba. La demostración es **un despliegue aparte**, nunca un modo que se pueda encender en una tienda real.

### 1.1 Qué es

- Un despliegue con `DEMO_MODE` activo y un negocio ficticio, «Abarrotes de Demostración», con clientes, notas, pagos, un día de pago que toca hoy y un caso en «Por revisar». Todo con nombres y celulares ficticios.
- Dos cuentas de prueba, dueña y empleado. Sus contraseñas las define el equipo al desplegar y van solo en las instrucciones de entrega del portal. No están en el repositorio ni en la página de entrada.
- Una franja fija en todas las pantallas: «Tienda de demostración. Los datos son ficticios.»

### 1.2 Lo que cambia en la demostración

| Tema | Comportamiento |
| --- | --- |
| Cobros con código | Reales: el código lo genera pey con la llave del despliegue. Quien quiera puede pagarlo de verdad. |
| Solicitud al celular | **Apagada**, salvo para una lista corta de celulares autorizados en la configuración. Así nadie usa la demo para mandar cobros a desconocidos. La pantalla lo explica. |
| Pago de demostración | Botón «Simular que el cliente pagó» en la pantalla de un cobro pendiente y en el cobro del cliente. Pasa por el mismo caso de uso que un pago real. |
| Comprobante de un pago simulado | Dice «Pago de demostración. No se movió dinero.» en lugar de «Pago confirmado por CoDi». La comprobación pública responde «De demostración». Nunca se presenta como un pago real. |
| Corte | Separa lo cobrado de verdad de lo simulado. |
| Límite de uso | Tope diario de cobros creados en la demo, para no agotar el límite de llamadas de pey. Al llegar al tope, la pantalla lo dice. |
| Restablecer | Botón de la dueña «Restablecer la demostración» y restablecimiento automático cada noche. Borra el negocio de demostración y lo vuelve a sembrar. |

### 1.3 Candados

- Los pagos simulados, la siembra y el restablecimiento viven en un módulo que **se niega a cargarse** si `DEMO_MODE` no está activo, igual que el simulador se niega a existir en Lambda sin él.
- El restablecimiento exige además que el identificador del negocio sea el de demostración. Con cualquier otro, falla sin borrar nada.
- `DEMO_MODE` se fija al desplegar, por contexto de CDK. No hay ajuste ni ruta que lo cambie en caliente.
- Un pago simulado guarda `source = DEMO`. Ese origen no existe fuera de la demostración, y las pruebas lo verifican.

### 1.4 Recorrido guiado

- Tarjeta «Recorrido» en la Libreta de la demo, con cinco pasos y su avance: anota un fiado, cobra una parte, abre la cuenta del cliente, paga o simula el pago, y comprueba el folio.
- Cada paso lleva a la pantalla correspondiente. El avance se guarda en ese navegador y se puede ocultar.
- El tercer paso abre Mi cuenta del cliente en otra pestaña, para ver los dos lados a la vez.

## 2. Bocina de cobros

Cuando pey confirma un pago, el teléfono del mostrador lo dice en voz alta. La regla para el tendero es simple: **si la bocina no lo dijo, el pago no llegó.**

### 2.1 Comportamiento

- Frase: «Pago recibido. Lupita pagó cien pesos.» Con centavos: «ciento cuarenta pesos con cincuenta centavos». Un abono: «Lupita abonó cien pesos».
- Solo anuncia pagos saldados. Un caso «Por revisar» suena distinto y no se lee en voz alta.
- Varios pagos seguidos se dicen en fila, sin encimarse. Cada evento se anuncia una sola vez.
- No anuncia eventos con más de 60 segundos de antigüedad; al reconectar los muestra en pantalla sin leerlos.
- Usa la voz en español del propio teléfono. Si no hay voz en español, suena la campanita actual.
- Los pagos simulados de la demo se anuncian como «Pago de demostración».

### 2.2 Ajustes, por dispositivo

- Tres opciones: silencio, campanita o voz. Y si dice el nombre o solo el monto.
- Botón «Probar la bocina».
- Los navegadores exigen un toque antes de permitir sonido: al abrir la app aparece «Activar la bocina» hasta que se toque una vez en esa sesión.

### 2.3 Modo mostrador

- Pantalla completa para dejar el teléfono parado junto a la caja: el último pago en grande, los cinco anteriores y el estado de la bocina.
- Mantiene la pantalla encendida mientras está abierta, si el navegador lo permite.
- No muestra saldos ni totales, para que la pueda ver cualquiera. Sirve igual para dueña y empleado.

### 2.4 Detalles técnicos

- El monto en palabras es una función propia, probada con casos de 1 centavo a 999,999.99: «un peso», «veintiún pesos», «cien», «ciento uno», «mil», «un millón» y centavos.
- La bocina se alimenta de los eventos de mostrador que ya existen; no agrega rutas.
- Antes de implementar, consultar la documentación vigente de síntesis de voz y de mantener la pantalla encendida, y su soporte en Android y iPhone.

## 3. Fiado en la calle

Tablero solo para la dueña. Responde tres preguntas: cuánto me deben, quién se está atrasando y cómo va la semana.

### 3.1 Contenido

| Bloque | Qué muestra |
| --- | --- |
| Total | Cuánto le deben y cuántos clientes. |
| Antigüedad | El saldo repartido según la edad de la nota más vieja de cada cliente: hasta 7 días, de 8 a 15, de 16 a 30 y más de 30. |
| Quién debe más | Los diez clientes con más saldo, con la edad de su nota más vieja y su último pago. Cada fila abre al cliente. |
| La semana | Por día, lo fiado y lo cobrado en los últimos 7 días. |
| Cómo cobró | Lo cobrado en 7 días por origen: mostrador, desde su celular y día de pago. |
| Quién anotó y quién cobró | Por persona de la tienda, en 7 días: notas anotadas y cobros hechos. |
| Notas en duda | Cuántas hay y por cuánto, con acceso a la lista. |

### 3.2 Cómo se calcula sin recorrer la tabla

- Cada cliente guarda `oldestOpenDebtAt`, la fecha de su nota abierta más vieja. Se actualiza en las mismas transacciones que anotan, saldan, cancelan o perdonan, que ya tienen a la mano las notas de ese cliente.
- Total, antigüedad y quién debe más salen de la lista de clientes, que la Libreta ya lee.
- La semana, el origen y la actividad por persona salen de siete lecturas por rango de llave, como el corte.
- La antigüedad es por cliente, no por nota: el saldo completo cae en el grupo de su nota más vieja. El tablero lo dice.
- El nombre de quien anotó o cobró se guarda como una etiqueta corta al momento de escribir, para no consultar el directorio de usuarios al leer.

### 3.3 Acceso

Ruta `GET /api/dashboard`, solo dueña. El empleado recibe la misma respuesta de «sin permiso» que en el corte.

## 4. «No reconozco esta nota»

El cliente puede decir, desde Mi cuenta, que una nota no es suya. La app no decide quién tiene razón: avisa a la tienda y aparta esa nota de los cobros hasta que se aclare.

### 4.1 Del lado del cliente

- En cada nota abierta: «No la reconozco». Elige un motivo de una lista fija: «No fui yo», «El monto no es» o «Ya la pagué». No hay texto libre.
- La nota queda marcada «En duda» y su página lo explica: la tienda ya fue avisada y esa nota no entra en sus pagos mientras se revisa.
- Puede quitar la duda él mismo mientras la tienda no la haya resuelto.
- Una sola duda por nota. Resuelta, ya no se puede volver a marcar.
- Límite: 5 dudas al día por cliente.

### 4.2 Qué cambia mientras está en duda

- **El saldo no cambia.** La nota sigue contando en lo que debe, y se muestra aparte: «En duda: $90.00».
- **Ningún cobro nuevo la incluye:** ni «Cobrar todo», ni un abono, ni el pago del cliente, ni el del día de pago. Lo disponible para cobrar baja en ese monto.
- No se puede marcar una nota que tiene un cobro en curso; primero hay que cancelar o esperar ese cobro.
- Una nota con pagos parciales sí se puede marcar: la duda cubre lo que falta.

### 4.3 Del lado de la tienda

- Aviso de mostrador: «Lupita no reconoce una nota de $90.00». No se lee en la bocina.
- Sección «Notas en duda» en la Libreta y marca en la cuenta del cliente.
- Resolver: **«Sí es suya»** (dueña o empleado) quita la duda y la nota vuelve a los cobros; **«Cancelar la nota»** (solo dueña) usa la cancelación que ya existe. Corregir el monto es cancelar y anotar de nuevo.
- Se guarda quién resolvió, cuándo y cómo. El cliente ve el resultado en su nota: «La tienda la revisó: se mantiene» o la nota desaparece de sus pendientes.

### 4.4 Datos y rutas

- Nota: `disputedAt`, `disputeReason`, `disputeResolvedAt`, `disputeResolution`, `disputeResolvedBy`.
- Cliente: `disputedCents`, mantenido en transacción. `available = balance − reserved − disputed`.
- Marcar y quitar la duda son transacciones con condición: nota abierta, sin nada apartado y sin duda previa.
- El invariante de saldos suma una igualdad: `disputed` del cliente = suma de lo que falta de sus notas en duda.
- Rutas: `POST` y `DELETE /public/debts/{id}/dispute`; `POST /api/debts/{id}/dispute/resolve`; `GET /api/disputes`.

## 5. Pantallas

| Lado | Pantalla |
| --- | --- |
| Jurado | Entrada de la demostración, franja fija y tarjeta de recorrido. |
| Tendero | Cobro pendiente con «Simular que el cliente pagó» (solo demo). |
| Tendero | Modo mostrador y ajustes de la bocina. |
| Dueña | Fiado en la calle. |
| Cliente | Nota con «No la reconozco», elegir motivo y nota en duda. |
| Tendero | Notas en duda y resolver. |

## 6. Pruebas y criterios de aceptación

- [ ] Con `DEMO_MODE` apagado, el módulo de demostración no carga, no existe la ruta de pago simulado y ningún comprobante puede decir «de demostración».
- [ ] El restablecimiento se niega a correr sobre un negocio que no es el de demostración.
- [ ] En la demo, una solicitud al celular a un número fuera de la lista se rechaza con un mensaje claro.
- [ ] Un pago simulado baja las notas, genera comprobante marcado y aparece separado en el corte.
- [ ] La bocina dice cada pago una sola vez, en orden, y no lee eventos viejos al reconectar.
- [ ] El monto en palabras pasa su tabla de casos.
- [ ] El tablero se arma sin leer todas las notas del negocio, y el empleado no lo puede abrir.
- [ ] Una nota en duda no entra en ningún cobro nuevo y el saldo no cambia.
- [ ] Marcar, quitar y resolver una duda conservan el invariante de saldos.
- [ ] Recorridos de punta a punta: el del jurado completo en la demo, y el de la nota en duda con dos navegadores.
- [ ] CI en verde con `cdk synth` en ambas variantes, normal y demostración.

## 7. Orden de entrega

1. Notas en duda.
2. Fiado en la calle.
3. Bocina y modo mostrador.
4. Tienda de demostración y recorrido.

La demostración va al final porque siembra y muestra todo lo anterior.

## 8. Resoluciones del 8 de diciembre de 2026

Antes de escribir código se leyó esta especificación contra `main` y el equipo resolvió cada punto. Donde esta sección difiere de las anteriores, manda esta.

### 8.1 Demostración

1. **Una sola variable `DEMO_MODE`.** En AWS la fija CDK desde el contexto `demoMode` y nada más la toca. En local se lee de `.env.local` al arrancar. `cdk synth` se prueba en las dos variantes; la de demostración no se despliega en esta entrega.
2. **Dos candados.** El módulo de demostración se niega a cargar sin `DEMO_MODE` (no es el candado del simulador, que se niega a existir dentro de Lambda siempre). Además, con `DEMO_MODE` activo la aplicación se niega a arrancar si el identificador del negocio no es el de demostración.
3. **Cuentas de prueba.** En local la entrada usa las dos identidades de desarrollo, sin contraseña. El comando que crea las cuentas pidiendo las contraseñas por entrada estándar es para el despliegue y se prueba con un doble del cliente de AWS.
4. **Restablecimiento nocturno.** Su función y su regla programada existen solo en la variante de demostración. Una prueba de infraestructura comprueba que la plantilla normal no las tiene ni tiene la ruta de pago simulado.
5. **Restablecer** lee toda la partición del negocio de demostración. Es la única excepción a «nada recorre la tabla», limitada a ese negocio por el candado del identificador.
6. Un código real creado antes de restablecer puede pagarse después y cae en «Por revisar» como pago sin cobro. Queda documentado.
7. **Tope diario:** 200 cobros al día, configurable por contexto.
8. **Lista de celulares autorizados:** se pasa al desplegar, nunca en el repositorio. Vacía por defecto; entonces toda solicitud al celular se rechaza con su mensaje, también la del día de pago automático.
9. La web sabe que es la demostración porque lo dice el servidor (`/api/me` y la cuenta pública), no un ajuste del navegador.
10. El pago simulado desde la página del cliente exige el mismo enlace firmado y el mismo límite de uso que crear un cobro.
11. El recorrido de punta a punta de la demostración levanta en CI un segundo entorno local.

### 8.2 Bocina

1. **Monto en palabras:** la función cubre hasta 999,999,999.99 y su tabla incluye «un millón de pesos» y «dos millones de pesos».
2. **Eventos:** no hay rutas nuevas, pero `GET /api/events` gana tipos (caso «Por revisar», nota en duda) y campos (si fue abono, hora del servidor, origen de demostración).
3. **Los cinco anteriores:** el modo mostrador pide los eventos desde el inicio del día con el mismo `since` y los muestra sin leerlos.
4. La frase «Pago de demostración» queda lista y probada en la función pura en el paso 3; el paso 4 la conecta.
5. **Los 60 segundos** se miden contra la hora del servidor.
6. **«Una sola vez» es por dispositivo.** Cada uno guarda el último evento anunciado.
7. El aviso de nota en duda no sale en el modo mostrador, que puede ver cualquiera.
8. «Pantalla completa» es una pantalla sin navegación; el iPhone no permite más.
9. **La frase «Si la bocina no lo dijo, el pago no llegó» se quita de todas las pantallas.** Con la bocina activa y conectada: «Bocina encendida: cada pago suena aquí». Si no: «Bocina en pausa: revisa la lista».
10. **El valor inicial es decir solo el monto.** La dueña activa el nombre.
11. **Soporte:** `speechSynthesis` y `navigator.wakeLock` del navegador, sin librerías. Ambos exigen un toque previo y HTTPS o localhost; ninguno funciona con la pantalla bloqueada. Los números de versión de iOS quedan «por confirmar en teléfono».

### 8.3 Fiado en la calle

1. **`oldestOpenDebtAt`.** Las transacciones de hoy no tienen a la mano las demás notas del cliente. Al anotar, la fecha se fija solo si el cliente no tenía. Al cerrar una nota solo hay trabajo si era la más vieja: se leen las notas abiertas de ese cliente por su llave y la transacción lleva una condición sobre el cliente. El verificador comprueba la fecha.
2. `lastPaidAt` en el cliente, escrito en la transacción que salda.
3. **Etiqueta de quien anotó o cobró:** el nombre de la cuenta y, si no tiene, «Dueña» o «Empleado». Nunca el correo. El comprobante guarda también quién creó el cobro.
4. Los pagos desde el celular del cliente y los del día de pago no aparecen en «Quién anotó y quién cobró»; sí en «Cómo cobró».
5. Una nota en duda cuenta para la antigüedad.
6. La pantalla de referencia no trae «Cómo cobró» ni «Notas en duda»; se agregan con el mismo lenguaje visual.
7. **Bloque nuevo:** de lo que se cerró en 7 y en 30 días, qué parte se cobró con CoDi y qué parte se cerró por fuera, en pesos y en porcentaje.
8. La antigüedad es por cliente y el tablero lo dice con claridad.

Bloque «De lo que se cerró: con CoDi y por fuera», pedido el 8 de diciembre de 2026:

- Dos periodos: 7 y 30 días. Pesos y porcentaje.
- Con CoDi: todo pago registrado en el periodo, abonos incluidos. Por fuera: lo que faltaba de cada nota cerrada con «Se pagó por fuera». Lo cancelado y lo perdonado no entran.
- Cada cierre por fuera deja un renglón con fecha (`CLOSEOUT#<fecha>#<nota>`), para leerlo por rango sin tocar las notas. Los cierres anteriores a este paso no lo tienen y no se cuentan.
- Propuesta nuestra, pendiente de confirmación del equipo; si cambia la definición, cambia solo el cálculo del tablero.

### 8.4 Notas en duda

1. **El candado está en la base de datos.** Mientras está en duda, la nota guarda `availableCents = 0`, que es la condición de toda escritura que aparta. Hay una prueba por origen: cobrar todo, notas elegidas, abono en mostrador (solicitud y link), pago del cliente (todo y abono), día de pago automático y de un toque.
2. **El verificador** comprueba que una nota en duda tiene `availableCents = 0` y que al resolver «sí es suya» vuelve a `amount − paid − forgiven − reserved`.
3. **Pagos que no son un cobro nuevo.** Un pago tardío, uno adicional y «Reintentar aplicar» tampoco tocan una nota en duda. Si lo disponible sin ella no alcanza, el pago va a «Por revisar».
4. **El cliente guarda `disputedCents` y `disputedCount`**, en la misma transacción y dentro del verificador.
5. **`GET /api/disputes`** sale de los clientes con algo en duda y de las notas abiertas de esos clientes. Sin índice nuevo.
6. **Volver a marcar:** el cliente que quitó su propia duda puede volver a marcar esa nota mientras la tienda no la haya resuelto. Tras resolverla, ya no.
7. **El botón dice lo que hace:** «Cancelar la nota» si no tiene pagos; «Perdonar lo que falta ($X)» si los tiene. Ambos solo de la dueña, en la misma transacción que cierra la duda.
8. Cancelar o perdonar una nota en duda desde la cuenta del cliente también baja `disputedCents` y cierra la duda.
9. **Día de pago con todo en duda:** el cliente aparece en «Hoy cobran» con la marca «En duda», no se le manda cobro y su fecha avanza.
10. Antes de marcar, la ruta pública vence los cobros caducados de ese cliente.
11. Los campos nuevos no existen en las tablas locales anteriores: se recrea la tabla local.

### 8.5 «Se pagó por fuera»

Motivo de cierre de una nota, en lugar de registrar un pago en efectivo.

- Usa el mecanismo de perdonar lo que falta: la nota queda `FORGIVEN` con `forgiveReason = SETTLED_OUTSIDE`. Sirve con o sin pagos previos, y no con un cobro en curso.
- **No es un pago:** no genera comprobante, no suena en la bocina y no cuenta como cobrado.
- Guarda quién y cuándo.
- Lo pueden hacer la dueña y el empleado.
- Es una acción secundaria en la nota, nunca en la pantalla de cobro.
- Ruta `POST /api/debts/{id}/settle-outside`. También es una forma de resolver una nota en duda (`resolution = SETTLED_OUTSIDE`), que responde al motivo «Ya la pagué».
