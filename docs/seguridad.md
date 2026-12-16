# Seguridad y privacidad

Qué protege Fiado, de quién, y con qué. Cada control apunta al archivo que lo implementa. Al final están las limitaciones conocidas. Para reportar una vulnerabilidad, ve [SECURITY.md](../SECURITY.md).

## Qué se protege

| Activo | Por qué importa |
| --- | --- |
| El saldo de cada cliente | Un pago falso o repetido borra una deuda real; uno perdido cobra dos veces. |
| La llave de pey y el secreto del webhook | Con la llave se crean cobros a nombre de la tienda; con el secreto se falsifican avisos de pago. |
| Nombre y celular de los clientes | Son datos personales. Es lo único que se guarda de ellos. |
| El corte y lo que está en la calle | Es el dinero del negocio; el empleado no debe ver acumulados. |

El dinero nunca pasa por Fiado: CoDi lo mueve del banco del cliente a la cuenta de la tienda. Fiado solo lleva la libreta.

## Modelo de amenazas

| Amenaza | Quién | Control principal |
| --- | --- | --- |
| Falsificar un aviso de pago para saldar una deuda | Cualquiera que conozca la dirección del webhook | Firma Standard Webhooks obligatoria |
| Reenviar un aviso verdadero para saldar dos veces | Atacante en la red o reintentos de pey | Idempotencia por `webhook-id` y por `transactionId` |
| Un pago que no corresponde (monto distinto, otra tienda, otra API key, sin cobro activo) | Error o abuso | No mueve saldos: va a «Por revisar» |
| Empleado que ve o cambia lo que no le toca | Usuario con sesión | Rol en el token, permisos en el servidor, respuestas filtradas |
| Un negocio que lee datos de otro | Usuario con sesión de otra tienda | Todas las llaves de la tabla llevan el negocio del token |
| Adivinar o alterar el enlace de Mi cuenta o de un comprobante | Cualquiera | Firma HMAC-SHA256, caducidad y versión |
| Abusar de las rutas públicas (enumerar, saturar, crear cobros en masa) | Cualquiera | Límites en API Gateway y por cliente |
| Fuga de secretos por el repositorio, el navegador o los registros | Error humano | Parameter Store, lectura en ejecución, registros sin cuerpos |
| Molestar a un tercero con solicitudes de cobro a su celular | Quien use la demostración | Candado de números de ejemplo y confirmación del celular |
| Incrustar el sitio en otra página o inyectar contenido | Sitio malicioso | Cabeceras de CloudFront |

## Controles

### Pagos y webhook

- **Firma obligatoria.** El webhook verifica cada aviso con la librería de Standard Webhooks (identificador, hora y firma). Sin firma válida responde 401 y no guarda nada; sin secreto configurado responde 503. La verificación no tiene interruptor, ni en local. [`webhook_verifier.py`](../services/src/fiado/infrastructure/webhook_verifier.py), [`webhook.py`](../services/src/fiado/entrypoints/webhook.py), [`receive_pey_webhook.py`](../services/src/fiado/application/receive_pey_webhook.py).
- **Cuerpo acotado.** Un aviso de más de 64 KB se rechaza con 413. [`webhook.py`](../services/src/fiado/entrypoints/webhook.py).
- **Una sola vez por transacción.** La entrega (`webhook-id`), el pago (`transactionId`), el cobro y la deuda se escriben en una misma transacción de DynamoDB con condiciones: si algo ya existía, nada cambia. [`dynamodb_payment_inbox.py`](../services/src/fiado/infrastructure/dynamodb_payment_inbox.py), [`record_payments.py`](../services/src/fiado/application/record_payments.py).
- **Lo que no cuadra no se aplica.** Segundo pago, monto distinto, cobro inexistente, otra tienda u otra API key terminan como excepción para que la dueña decida. [`settlement.py`](../services/src/fiado/domain/settlement.py).
- **Conciliación por el mismo camino.** «Verificar el pago» consulta a pey y pasa por el mismo caso de uso que el webhook, así que tampoco puede aplicar dos veces. [`verify_payment.py`](../services/src/fiado/application/verify_payment.py).
- **Conceptos seguros para el banco.** El concepto que viaja a pey va sin acentos ni símbolos y recortado, para que ningún banco lo rechace ni lleve texto libre de más. [`charges.py`](../services/src/fiado/domain/charges.py) (`bank_safe_concept`), [`pey_client.py`](../services/src/fiado/infrastructure/pey_client.py).

### Identidad, roles y aislamiento

- **Cognito.** Dos grupos, dueño y empleado. API Gateway valida el token antes de llegar a la Lambda. Contraseña de 10 caracteres o más; el registro propio está apagado. [`auth-stack.ts`](../infra/lib/auth-stack.ts), [`api-stack.ts`](../infra/lib/api-stack.ts).
- **Permisos en el servidor.** El rol sale del token y cada caso de uso lo exige; la interfaz solo oculta lo que el servidor ya niega. [`roles.py`](../services/src/fiado/domain/roles.py), [`api.py`](../services/src/fiado/entrypoints/api.py).
- **Aislamiento por negocio.** Cada petición trabaja con el negocio de su token y todas las llaves empiezan con `STORE#<id>`; un pago de otra tienda se aparta como excepción. [`tenancy.py`](../services/src/fiado/entrypoints/tenancy.py), [`dynamodb_ledger.py`](../services/src/fiado/infrastructure/dynamodb_ledger.py).

### Secretos e IAM

- **Parameter Store, `SecureString`.** La llave de pey, el secreto del webhook y la llave de firma de enlaces se crean a mano; no pasan por el repositorio, por CDK ni por variables de entorno. Las Lambdas los leen en ejecución y los guardan en memoria cinco minutos como máximo. [`secrets.py`](../services/src/fiado/infrastructure/secrets.py), [`api-stack.ts`](../infra/lib/api-stack.ts).
- **Mínimo privilegio.** Cada Lambda recibe solo los parámetros y las acciones de DynamoDB que usa: la del webhook no puede leer la llave de pey y la de API no puede leer el secreto del webhook. Descifrar solo se permite a través de Parameter Store. [`api-stack.ts`](../infra/lib/api-stack.ts) (`grantSecrets`), con pruebas en [`stacks.test.ts`](../infra/test/stacks.test.ts).
- **Nada de AWS en el navegador.** El sitio solo conoce la dirección de la API y los identificadores públicos de Cognito.

### Enlaces públicos

- **Firmados con HMAC-SHA256.** El enlace de Mi cuenta y el de comprobante llevan una firma con una llave del negocio de 32 bytes o más; no se guarda ningún token y la comparación es en tiempo constante. [`links.py`](../services/src/fiado/domain/links.py).
- **Caducidad y apagado.** El enlace de Mi cuenta deja de servir tras 180 días sin movimiento (ajustable) y la tienda puede apagarlo: al volver a encenderlo cambia la versión y el enlace anterior muere. [`public_account.py`](../services/src/fiado/application/public_account.py).
- **Límites.** Las rutas públicas tienen tope en API Gateway (10 por segundo) y topes propios por cliente: lecturas, cobros nuevos por rato y por día, verificaciones y notas en duda. [`rate_limits.py`](../services/src/fiado/application/rate_limits.py), [`api-stack.ts`](../infra/lib/api-stack.ts).

### Sitio

- **Cabeceras de CloudFront.** HSTS de un año con subdominios, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` y una política de contenido con `frame-ancestors 'none'`. La política de contenido va hoy en `Content-Security-Policy-Report-Only`. [`web-stack.ts`](../infra/lib/web-stack.ts).
- **Bucket privado.** S3 bloquea el acceso público y exige TLS; solo CloudFront lo lee. [`web-stack.ts`](../infra/lib/web-stack.ts).
- **La PWA no guarda datos de la API.** El service worker solo guarda el cascarón del sitio. [`web/public/`](../web/public/).

### Datos personales

- **Mínimos.** De un cliente se guardan nombre y celular, con el consentimiento y su fecha. Hay aviso de privacidad en el sitio. [`customers.py`](../services/src/fiado/domain/customers.py), [`privacidad/`](../web/src/app/privacidad/).
- **El empleado ve cuatro dígitos.** El celular completo, las fechas y los acumulados solo salen en respuestas a la dueña; el filtro está en el servidor. [`presenters.py`](../services/src/fiado/entrypoints/presenters.py).
- **Registros sin datos.** Los registros llevan identificadores, nunca el cuerpo de un aviso ni un celular completo, y se conservan una semana. [`webhook.py`](../services/src/fiado/entrypoints/webhook.py), [`log-group.ts`](../infra/lib/log-group.ts).
- **Candado de números de ejemplo.** A un celular del rango ficticio `55000001xx` nunca sale una solicitud de cobro: el servidor responde 409 `EXAMPLE_PHONE` por cualquier camino. [`customers.py`](../services/src/fiado/domain/customers.py) (`is_seed_phone`).
- **Solo datos ficticios** en el código, las pruebas, las capturas y los commits.

### Operación

- **Alarmas.** Cinco alarmas de CloudWatch avisan a un tema de SNS: errores y 5xx del webhook, errores del día de pago, mensajes en su cola de fallos y casos de «Por revisar» con más de un día. [`api-stack.ts`](../infra/lib/api-stack.ts), [`emf_telemetry.py`](../services/src/fiado/infrastructure/emf_telemetry.py).
- **Recuperación.** La tabla tiene recuperación a un punto en el tiempo. [`data-stack.ts`](../infra/lib/data-stack.ts).
- **CI sin credenciales.** El flujo de CI solo lee el repositorio; no despliega. [`ci.yml`](../.github/workflows/ci.yml).
- **Búsqueda de secretos.** El CI corre gitleaks sobre todo el historial en cada PR. Solo se permiten los valores ficticios ya revisados, cada uno atado a su archivo. [`.gitleaks.toml`](../.gitleaks.toml).
- **Auditoría.** Auditoría con gitleaks 8.24.2 sobre 146 commits (todo el historial de `main`) el 15 de diciembre de 2026: sin secretos reales.

## Limitaciones conocidas

- **La política de contenido no se aplica todavía.** Está en modo de solo informe; pasa a aplicada cuando se revise que no rompe nada.
- **Sin segundo factor ni passkeys.** La sesión depende de correo y contraseña.
- **Sin WAF.** El plan gratuito de AWS no lo admite con CloudFront; la defensa contra abuso son los límites de API Gateway y los propios.
- **Los enlaces son al portador.** Quien tenga el enlace de Mi cuenta ve esa cuenta, puede pagarla, elegir día de pago y marcar una nota en duda; no puede anotar ni cobrar. El enlace de comprobante no caduca ni se puede anular, a propósito: es la prueba del cliente.
- **Rotación manual.** La llave de pey, el secreto del webhook y la llave de enlaces se rotan a mano en Parameter Store.
- **Alarmas sin destinatario hasta suscribirse.** El tema de SNS nace sin suscriptores.
- **Borrado de clientes.** La app todavía no lo ofrece; una solicitud de borrado se atiende a mano en la tabla.
- **Alta de tiendas sin probar con servicios reales.** El registro de tiendas nuevas está hecho y apagado; hasta probarlo con Cognito y pey reales, la instalación atiende a un solo negocio.
- **CORS depende del despliegue.** Sin el contexto `webUrl`, la API queda con origen abierto; el despliegue documentado siempre lo pasa.
- **pey no tiene ambiente de pruebas.** Las pruebas automáticas usan un simulador propio; lo real se comprobó con pagos de un centavo.
- **Sin revisión externa.** No ha habido auditoría ni prueba de penetración de terceros.
