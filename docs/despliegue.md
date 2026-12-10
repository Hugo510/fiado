# Despliegue en AWS (plan gratuito)

Dec 10, 2026 · Equipo AMIR

Pasos, en orden, para llevar Fiado a una cuenta nueva de AWS en el plan gratuito (Free plan): la tienda normal, la tienda de demostración y cómo borrarlo todo al final.

Este documento no trae ningún valor real. Todo lo que va entre `<...>` es un marcador que se sustituye al escribir el comando y nunca se guarda en el repositorio.

Los comandos están en una sola línea para que funcionen igual en PowerShell y en bash.

## Lo que se despliega

Cada variante son cuatro stacks. La de demostración usa los mismos, con otro nombre (`FiadoDemoData`, `FiadoDemoAuth`, `FiadoDemoApi`, `FiadoDemoWeb`) y sus propios recursos: no comparte nada con la normal.

| Stack | Servicios de AWS | Qué hay en cada uno |
| --- | --- | --- |
| `FiadoData` | DynamoDB | Una tabla con cobro por uso, dos índices, caducidad automática y recuperación a un punto en el tiempo. |
| `FiadoAuth` | Cognito | Un grupo de usuarios, los grupos `owner` y `employee` y el cliente web. |
| `FiadoApi` | API Gateway (HTTP API), Lambda, EventBridge Scheduler, SQS, SNS, CloudWatch (registros, métricas y alarmas), IAM | Seis funciones en Python sobre ARM64 con una capa de dependencias, el programador del día de pago (cada 15 minutos), su cola de fallos, cinco alarmas y un tema de avisos sin suscriptores. |
| `FiadoWeb` | S3, CloudFront, Lambda, CloudWatch (registros), IAM | Un bucket privado, una distribución con una función de CloudFront y la función que sube el sitio en cada despliegue. |

La demostración agrega a `FiadoDemoApi` una función más (el restablecimiento nocturno) y su programador, a las 3:00 de la Ciudad de México. No usa ningún servicio distinto.

Además, `cdk bootstrap` crea una sola vez por cuenta y región el stack `CDKToolkit`: un bucket de S3, un repositorio de ECR vacío, un parámetro de Systems Manager y roles de IAM. CloudFormation y KMS (llaves administradas por AWS) se usan sin costo.

Los secretos no están en ningún stack: son cuatro parámetros cifrados por variante en Parameter Store de Systems Manager, que se crean a mano (paso 3).

Nada cobra por existir. No hay VPC ni NAT, ni Secrets Manager, ni concurrencia aprovisionada, ni concurrencia reservada salvo que se pida, y los registros de todas las funciones se guardan 7 días.

### Disponibilidad en el plan gratuito

Consultado el 10 de diciembre de 2026. Todos los servicios de la tabla están en la lista de servicios del plan gratuito: [Supported AWS services for Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html). Parameter Store no aparece por separado: entra como parte de AWS Systems Manager, que sí está en la lista. La política que lo aplica permite completos `dynamodb`, `lambda`, `cloudfront`, `cognito-idp`, `scheduler`, `apigateway` y `s3`: [Managed policies for your organization](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html).

Tres límites del plan gratuito que sí nos tocan:

- No admite Lambda@Edge ni funciones entre regiones. Fiado no los usa: la reescritura de rutas es una función de CloudFront, que sí está permitida.
- Las regiones permitidas son `us-east-1`, `us-west-2` y la que se elige al crear la cuenta. Usa `us-east-1`.
- El plan termina a los 6 meses o al agotarse los créditos, lo que pase primero. Ahí AWS suspende la cuenta, guarda los datos 90 días y después los borra: [AWS Free Tier FAQs](https://aws.amazon.com/free/free-tier-faqs/). Mientras no se pase al plan de pago no hay ningún cargo.

Un punto sin confirmar en la documentación: la tabla se declara como `AWS::DynamoDB::GlobalTable` con una sola réplica, y el plan gratuito no admite funciones entre regiones. Con una sola región no debería contar como tal. `FiadoData` es el primer stack en desplegarse, así que si AWS lo rechaza se sabe en el primer minuto y sin haber creado nada más.

## Costo mensual estimado

Supuestos: unos 300 llamados a la API al día (9,000 al mes), región `us-east-1`, precios de lista en dólares consultados el 10 de diciembre de 2026. Las cifras son por variante. En el plan gratuito todo sale de los créditos; no se cobra nada.

| Servicio | Uso al mes | Costo estimado | Fuente |
| --- | --- | --- | --- |
| Parameter Store | 4 parámetros estándar | 0.00 (los parámetros estándar no tienen cargo; se cifran con la llave administrada por AWS, sin costo) | [Precios](https://aws.amazon.com/systems-manager/pricing/) |
| Lambda | Unas 12,000 ejecuciones: 9,000 de la API más 2,880 del día de pago | 0.00 (incluye 1 millón de ejecuciones y 400,000 GB-segundo al mes; sin eso serían unos 0.05) | [Precios](https://aws.amazon.com/lambda/pricing/) |
| API Gateway (HTTP API) | 9,000 llamados | 0.01 (1.00 por millón) | [Precios](https://aws.amazon.com/api-gateway/pricing/) |
| DynamoDB | Unas 50,000 lecturas y escrituras, menos de 1 GB | 0.03 (0.625 por millón de escrituras, 0.125 por millón de lecturas, 0.25 por GB y 0.20 por GB de recuperación) | [Precios](https://aws.amazon.com/dynamodb/pricing/) |
| Cognito | Menos de 10 usuarios activos | 0.00 (10,000 usuarios activos gratis al mes, sin cuota fija) | [Precios](https://aws.amazon.com/cognito/pricing/) |
| CloudFront | Menos de 1 GB y de 100,000 solicitudes | 0.00 (1 TB, 10 millones de solicitudes y 2 millones de ejecuciones de funciones gratis al mes, sin cuota fija) | [Precios](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/) |
| S3 | Unos MB del sitio y de los paquetes de CDK | Menos de 0.01 | [Precios](https://aws.amazon.com/s3/pricing/) |
| EventBridge Scheduler | 2,880 invocaciones (2,910 en la demostración) | 0.00 (14 millones gratis al mes) | [Precios](https://aws.amazon.com/eventbridge/pricing/) |
| SQS y SNS | Casi nada: solo fallos y alarmas | 0.00 (1 millón de solicitudes de SQS gratis al mes) | [SQS](https://aws.amazon.com/sqs/pricing/), [SNS](https://aws.amazon.com/sns/pricing/) |
| CloudWatch | Unos MB de registros, 5 alarmas y las métricas propias | De 0.00 a 3.00 (incluye 5 GB de registros, 10 alarmas y 10 métricas; después, 0.10 por alarma y 0.30 por métrica) | [Precios](https://aws.amazon.com/cloudwatch/pricing/) |
| **Total por variante** | | **De 0.05 a 3.05** | |

Las dos variantes juntas: de 0.10 a 6.10 dólares al mes, de los 100 de crédito.

Dos notas sobre la estimación, que es nuestra y no una cotización de AWS:

- El rango de CloudWatch viene de las métricas propias. Cada combinación de métrica y dimensión cuenta como una métrica y solo se cobra por las horas en que se publica. Con poco movimiento casi todas caben en las 10 incluidas; el tope de 3.00 supone unas 10 métricas de más publicándose todo el mes.
- Las 10 alarmas incluidas son por cuenta: con las dos variantes desplegadas quedan justas.

### Por qué Parameter Store y no Secrets Manager

Secrets Manager cobra 0.40 dólares por secreto al mes aunque nadie use la aplicación: 3.20 entre las dos variantes ([precios](https://aws.amazon.com/secrets-manager/pricing/)). Los parámetros estándar de Parameter Store no tienen cargo. A cambio, CloudFormation no crea parámetros cifrados, así que los cuatro se crean a mano, incluida la llave de enlaces.

## Antes de empezar

En el equipo desde el que se despliega:

- Node.js 22 y Python 3.13 con `pip`. CDK arma la capa de dependencias de las funciones con `pip`, sin Docker.
- AWS CLI versión 2.
- El repositorio clonado y al día con `main`.
- De pey, a la mano pero fuera del repositorio: la API key de la cuenta de prueba y el `bankAccountId` que recibe los cobros.

## 1. Crear la cuenta de AWS

1. Crea la cuenta en [aws.amazon.com/free](https://aws.amazon.com/free/) y elige el plan gratuito (Free plan). Pide una tarjeta, pero no la cobra mientras la cuenta siga en ese plan.
2. Elige la región `us-east-1`.
3. Activa la verificación en dos pasos del usuario raíz.
4. Inicia sesión en la CLI con un usuario administrador: `aws login` (AWS CLI 2.32 o posterior) o `aws configure sso`.
5. Comprueba la cuenta y la región:

   ```bash
   aws sts get-caller-identity
   aws configure get region
   ```

6. Revisa la cuota de ejecuciones simultáneas de Lambda:

   ```bash
   aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions
   ```

   En una cuenta nueva suele ser 10. Alcanza para la escala del hackatón. Por eso la concurrencia reservada de la función pública está apagada: AWS exige dejar 100 ejecuciones sin reservar y con esa cuota el despliegue fallaría. Si más adelante la cuota sube a 1,000, se puede reservar con `-c publicConcurrency=<n>`.

## 2. Preparar CDK

1. Compila el sitio e instala las dependencias de la infraestructura:

   ```bash
   cd web
   npm ci
   npm run build
   cd ../infra
   npm ci
   ```

2. Prepara la cuenta para CDK. Se hace una sola vez por cuenta y región:

   ```bash
   npx cdk bootstrap aws://<ID_DE_CUENTA>/us-east-1
   ```

3. Comprueba que las dos variantes sintetizan:

   ```bash
   npm run synth
   npm run synth:demo
   ```

## 3. Crear los secretos a mano

Los secretos son parámetros cifrados (`SecureString`) de Parameter Store. No pertenecen a ningún stack y ningún valor pasa por el repositorio ni por CDK. Se crean antes de desplegar, con la llave de cifrado por defecto de la cuenta (sin `--key-id`).

Cada variante tiene los suyos: la normal bajo `/fiado/main/` y la demostración bajo `/fiado/tienda-de-demostracion/`. Si la tienda normal se despliega con otro `storeId`, la ruta es `/fiado/<storeId>/`.

1. La API key de pey y la cuenta que recibe los cobros, para la tienda normal:

   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-api-key --value "<API_KEY_DE_PEY>"
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-bank-account-id --value "<BANK_ACCOUNT_ID>"
   ```

2. La llave con la que se firman los enlaces de Mi cuenta. Es un valor al azar que nadie necesita ver. En PowerShell:

   ```powershell
   aws ssm put-parameter --type SecureString --name /fiado/main/link-signing-key --value ((1..2 | ForEach-Object { [guid]::NewGuid().ToString("N") }) -join "")
   ```

   En bash:

   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/link-signing-key --value "$(openssl rand -hex 32)"
   ```

   Cambiarla después anula todos los enlaces de Mi cuenta y de comprobantes ya compartidos.

3. Repite los pasos 1 y 2 para la demostración, cambiando `/fiado/main/` por `/fiado/tienda-de-demostracion/`. Usa una llave de enlaces distinta.

4. Comprueba los nombres. Esto no muestra ningún valor:

   ```bash
   aws ssm get-parameters-by-path --path /fiado --recursive --query "Parameters[].Name"
   ```

Los comandos del paso 1 quedan en el historial de la terminal. Para evitarlo, crea esos parámetros desde la consola de AWS: Systems Manager, «Parameter Store», «Create parameter», tipo «SecureString».

Para cambiar un valor, el mismo comando con `--overwrite`. Las funciones leen el parámetro al ejecutarse y lo guardan cinco minutos en memoria: no hace falta volver a desplegar.

El secreto del webhook es el cuarto parámetro y se crea en el paso 5, porque pey lo muestra una sola vez al registrar la dirección. Mientras no exista, el webhook responde 503 y lo demás funciona.

## 4. Desplegar la variante normal

Los comandos de `cdk` de aquí en adelante se corren en `infra/`.

La dirección del sitio no existe hasta el primer despliegue, y la API la necesita para aceptar solo ese origen. Por eso son dos pasadas.

1. Primera pasada. CDK avisa que CORS queda abierto; es lo esperado aquí.

   ```bash
   npx cdk deploy --all -c storeName="<NOMBRE_DEL_NEGOCIO>"
   ```

2. Anota las salidas: `FiadoWeb.SiteUrl`, `FiadoApi.ApiUrl`, `FiadoApi.PeyWebhookUrl`, `FiadoAuth.UserPoolId` y `FiadoApi.SecretParametersPath`, que debe ser `/fiado/main/`.

3. Segunda pasada, ya con la dirección del sitio:

   ```bash
   npx cdk deploy --all -c storeName="<NOMBRE_DEL_NEGOCIO>" -c webUrl=<SITE_URL>
   ```

4. Comprueba que responde. Debe decir `{"status": "ok", "service": "fiado"}`:

   ```bash
   curl <API_URL>/health
   ```

El contexto no se guarda entre despliegues: cada `cdk deploy` posterior debe repetir los mismos `-c`. Si falta `webUrl`, CORS vuelve a quedar abierto. Los contextos opcionales (`peyApiKeyId`, `storeTimezone`, `minPartialCents`, `peyWebhookSecretFormat`, `publicConcurrency`) están descritos en el [README](../README.md#puesta-en-marcha-con-pey).

## 5. Registrar el webhook en pey

El orden importa: cada API key de pey admite un solo webhook y su secreto aparece una sola vez.

1. Entra a [portal.pey.mx/developers](https://portal.pey.mx/developers), abre el engrane de la API key, pega `<PEY_WEBHOOK_URL>` y elige «Crear Webhook».
2. Copia el secreto que muestra el portal y crea su parámetro enseguida:

   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-webhook-secret --value "<SECRETO_DEL_WEBHOOK>"
   ```

3. Mientras ese parámetro no exista, la ruta responde 503 y no guarda nada. Si la firma falla con el secreto ya cargado, revisa el formato en el [README](../README.md#formato-del-secreto-del-webhook).

## 6. Crear la cuenta de la dueña de la tienda normal

El grupo de usuarios no tiene registro abierto. La primera cuenta se crea a mano:

```bash
aws cognito-idp admin-create-user --user-pool-id <USER_POOL_ID> --username <CORREO_DE_LA_DUENA> --user-attributes Name=email,Value=<CORREO_DE_LA_DUENA> Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id <USER_POOL_ID> --username <CORREO_DE_LA_DUENA> --group-name owner
```

Cognito manda al correo una contraseña temporal, que se cambia al entrar por primera vez. Para un empleado, lo mismo con el grupo `employee`.

## 7. Desplegar la variante de demostración

Son otros stacks, otra tabla, otro grupo de usuarios y otro sitio. `storeName` y `storeId` no aplican: el negocio es siempre `tienda-de-demostracion`.

1. Primera pasada:

   ```bash
   npx cdk deploy --all -c demoMode=true
   ```

2. Anota las salidas de `FiadoDemoWeb`, `FiadoDemoApi` y `FiadoDemoAuth`.

3. Segunda pasada, con la dirección del sitio de demostración:

   ```bash
   npx cdk deploy --all -c demoMode=true -c webUrl=<SITE_URL_DE_LA_DEMOSTRACION> -c demoDailyChargeLimit=200
   ```

   Para permitir la solicitud al celular a números concretos, agrega `-c demoPushAllowlist=<CELULARES_DE_10_DIGITOS_SEPARADOS_POR_COMAS>`. Sin esa lista, toda solicitud al celular se rechaza con un mensaje. La lista nunca se escribe en el repositorio.

4. La demostración crea códigos de cobro reales en pey y simula el pago: por eso necesita los parámetros de `/fiado/tienda-de-demostracion/` que se crearon en el paso 3.

5. El webhook de la demostración es opcional. Solo hace falta si alguien va a pagar de verdad un código de la demostración. Como cada API key admite un solo webhook, exige una segunda API key de pey: no registres esta dirección con la llave de la tienda normal, porque le quitaría su webhook.

6. Comprueba que `curl <API_URL_DE_LA_DEMOSTRACION>/health` dice que es la demostración.

## 8. Crear las cuentas de prueba del jurado

Desde la raíz del repositorio, con el grupo de usuarios de `FiadoDemoAuth`:

```bash
npm run demo:accounts -- --user-pool-id <USER_POOL_ID_DE_LA_DEMOSTRACION>
```

- Crea dos cuentas: `duena@demo.fiado.example` y `empleado@demo.fiado.example`. Se cambian con `--owner-email` y `--employee-email`.
- Pide las contraseñas por entrada estándar, primero la de la dueña y después la del empleado: al menos 10 caracteres, con una minúscula y un número, distintas entre sí. No se muestran, no se guardan y no viajan por correo.
- Volver a correrlo cambia las contraseñas.
- Entrega al jurado la dirección del sitio de demostración y las dos contraseñas por un canal aparte. No van en el repositorio, en el video ni en la descripción pública.

La demostración se restablece sola cada noche a las 3:00 (hora de la Ciudad de México) y la dueña puede restablecerla desde Cuenta.

## 9. Revisión final

- [ ] `/health` responde en las dos variantes.
- [ ] La dueña entra en el sitio normal, anota un fiado y genera un cobro.
- [ ] El jurado entra con las dos cuentas de la demostración y el pago simulado salda la nota.
- [ ] `webUrl` quedó puesto en las dos variantes: el despliegue ya no muestra la advertencia de CORS.
- [ ] En la consola de facturación, los créditos bajan centavos al día, no dólares.

Las pruebas reales que siguen (teléfono, pey con un centavo) están en el [README](../README.md#primera-prueba-real).

## 10. Borrarlo todo al final

1. En el portal de pey, borra los webhooks registrados. Si las API key ya no se van a usar, revócalas.

2. Destruye los stacks de las dos variantes, desde `infra/`:

   ```bash
   npx cdk destroy --all -c demoMode=true
   npx cdk destroy --all
   ```

   Esto borra las funciones, la API, las alarmas, la distribución y los registros.

3. Borra los parámetros de las dos variantes, que no pertenecen a ningún stack:

   ```bash
   aws ssm delete-parameters --names /fiado/main/pey-api-key /fiado/main/pey-bank-account-id /fiado/main/link-signing-key /fiado/main/pey-webhook-secret
   aws ssm delete-parameters --names /fiado/tienda-de-demostracion/pey-api-key /fiado/tienda-de-demostracion/pey-bank-account-id /fiado/tienda-de-demostracion/link-signing-key
   ```

4. CloudFormation conserva a propósito lo que guarda datos: la tabla, el grupo de usuarios y el bucket del sitio de cada variante. Localízalos:

   ```bash
   aws dynamodb list-tables
   aws cognito-idp list-user-pools --max-results 20
   aws s3 ls
   ```

5. Bórralos uno por uno. Son dos de cada tipo, uno por variante. No se puede deshacer:

   ```bash
   aws dynamodb delete-table --table-name <NOMBRE_DE_LA_TABLA>
   aws cognito-idp delete-user-pool --user-pool-id <USER_POOL_ID>
   aws s3 rb s3://<BUCKET_DEL_SITIO> --force
   ```

6. Borra lo que dejó `cdk bootstrap`. El bucket de CDK guarda versiones y se vacía más fácil desde la consola de S3 («Empty» y después «Delete»); luego:

   ```bash
   aws ecr delete-repository --repository-name <REPOSITORIO_DE_CDK> --force
   aws cloudformation delete-stack --stack-name CDKToolkit
   ```

7. Comprueba que no quedó nada con costo:

   ```bash
   aws cloudformation list-stacks --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE DELETE_FAILED
   aws ssm get-parameters-by-path --path /fiado --recursive --query "Parameters[].Name"
   aws logs describe-log-groups --query "logGroups[].logGroupName"
   ```

   Un grupo de registros que haya quedado se borra con `aws logs delete-log-group --log-group-name <NOMBRE>`.

8. Si la cuenta ya no se va a usar, ciérrala desde la consola: «Account», «Close account». Es lo único que garantiza que no quede nada.
