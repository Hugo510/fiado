# Despliegue en AWS (plan gratuito)

Dec 11, 2026 · Equipo AMIR

Pasos, en orden, para llevar Fiado a una cuenta nueva de AWS en el plan gratuito (Free plan): la tienda normal, la tienda de demostración y cómo borrarlo todo al final.

La cuenta es del registro nuevo de AWS («Sign up for AWS (new)»): se entra con un AWS Builder ID, no hay usuario raíz, la región la asigna AWS y la administración se hace en [AWS Settings](https://settings.aws.com). Las diferencias con el registro de siempre están en [Compare sign-up options](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html#compare-sign-up-options).

Este documento no trae ningún valor real. Todo lo que va entre `<...>` es un marcador que se sustituye al escribir el comando y nunca se guarda en el repositorio.

Los comandos están en una sola línea para que funcionen igual en PowerShell y en bash.

## Estado actual: dormido (desde el 28 dic 2026)

Fiado sigue desplegado, pero ya no cobra solo. Lee esta sección antes de volver a desplegar.

**Qué se apagó.** El 28 de diciembre de 2026, en la tienda normal (`FiadoApi`):

- El programador del día de pago (EventBridge Scheduler, cada 15 minutos) quedó en `DISABLED`. La función del día de pago ya no se ejecuta.
- Las acciones de las cinco alarmas de CloudWatch están desactivadas. Las alarmas siguen evaluando sus métricas, pero ya no avisan al tema de SNS.

**Por qué.** Para que no salgan cobros automáticos a pey después del hackatón.

**Qué sigue en línea.** El sitio y la API. Se puede entrar, anotar y cobrar a mano, y el webhook sigue recibiendo los avisos de pey.

> [!WARNING]
> El cambio se hizo con la CLI de AWS, fuera de CloudFormation, así que la plantilla de `FiadoApi` sigue diciendo que el programador está encendido y que las alarmas avisan. Un `cdk deploy` de `FiadoApi` que toque el programador o las alarmas puede reactivarlos sin avisar. Antes de desplegar, decide si quieres despertarlo. Si no quieres, revisa el estado al terminar el despliegue con los comandos de «Comprobar el estado» y, si algo se encendió, vuelve a dormirlo.

Los comandos de esta sección son para PowerShell y se ejecutan en la misma terminal, en orden. No traen ningún nombre de la cuenta: los buscan en el momento.

### Buscar los nombres

```powershell
$env:AWS_PROFILE = "fiado"
$env:AWS_DEFAULT_REGION = "us-east-2"
$schedule = aws scheduler list-schedules --name-prefix FiadoApi- --query "Schedules[?contains(Name, 'PaydaySchedule')].Name" --output text
$alarms = (aws cloudwatch describe-alarms --alarm-name-prefix FiadoApi- --query "MetricAlarms[].AlarmName" --output text) -split "\s+" | Where-Object { $_ }
$schedule
$alarms
```

Deben salir un nombre de programador y cinco de alarmas. Si sale otra cantidad, no sigas: revisa la sesión (`aws sts get-caller-identity`), la región y que `FiadoApi` siga desplegado. Si la sesión venció, entra de nuevo con `aws login --profile fiado`.

El prefijo `FiadoApi-` deja fuera a la variante de demostración (`FiadoDemoApi-`), que tiene su propio programador y sus propias alarmas. Estos comandos no la tocan.

### Comprobar el estado

```powershell
aws scheduler get-schedule --name $schedule --query "{Estado:State,Expresion:ScheduleExpression,Zona:ScheduleExpressionTimezone,Ventana:FlexibleTimeWindow.Mode,Reintentos:Target.RetryPolicy}"
aws cloudwatch describe-alarms --alarm-names $alarms --query "MetricAlarms[].[AlarmName,ActionsEnabled]" --output table
```

Dormido: `Estado` dice `DISABLED` y las cinco alarmas dicen `False`. Despierto: `ENABLED` y `True`.

### Cómo despertarlo

`update-schedule` no cambia un solo campo: sustituye toda la configuración del programador, y lo que no se manda regresa a su valor por defecto ([update-schedule](https://docs.aws.amazon.com/cli/latest/reference/scheduler/update-schedule.html), consultado el 28 de diciembre de 2026). Por eso se lee primero la configuración actual con `get-schedule` y se reenvía completa (expresión, zona horaria, ventana, descripción y destino con su cola de fallos y sus reintentos), cambiando solo el estado. `to_string` la entrega como JSON en ASCII, para que los acentos de la descripción no se dañen en el camino.

```powershell
$state = "ENABLED"
$file = Join-Path $env:TEMP "fiado-schedule.json"
aws scheduler get-schedule --name $schedule --query "to_string({Name:Name,GroupName:GroupName,ScheduleExpression:ScheduleExpression,ScheduleExpressionTimezone:ScheduleExpressionTimezone,FlexibleTimeWindow:FlexibleTimeWindow,Description:Description,ActionAfterCompletion:ActionAfterCompletion,Target:Target,State:'$state'})" --output text | Set-Content -Encoding ascii $file
aws scheduler update-schedule --cli-input-json "file://$file"
Remove-Item $file
aws cloudwatch enable-alarm-actions --alarm-names $alarms
```

Después repite «Comprobar el estado»: además de `ENABLED`, la expresión debe seguir en `rate(15 minutes)`, la ventana en `OFF` y los reintentos como estaban.

Al despertarlo, el programador vuelve a correr cada 15 minutos y manda los cobros de los clientes que tengan día de pago. Revisa antes en la aplicación quién tiene uno.

### Cómo volver a dormirlo

Lo mismo, con `DISABLED` y `disable-alarm-actions`:

```powershell
$state = "DISABLED"
$file = Join-Path $env:TEMP "fiado-schedule.json"
aws scheduler get-schedule --name $schedule --query "to_string({Name:Name,GroupName:GroupName,ScheduleExpression:ScheduleExpression,ScheduleExpressionTimezone:ScheduleExpressionTimezone,FlexibleTimeWindow:FlexibleTimeWindow,Description:Description,ActionAfterCompletion:ActionAfterCompletion,Target:Target,State:'$state'})" --output text | Set-Content -Encoding ascii $file
aws scheduler update-schedule --cli-input-json "file://$file"
Remove-Item $file
aws cloudwatch disable-alarm-actions --alarm-names $alarms
```

### Respaldo de los datos

Antes de dormirlo se sacó un respaldo de los datos. Está guardado fuera de este repositorio.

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

Los secretos no están en ningún stack: son parámetros cifrados en Parameter Store de Systems Manager, que se crean a mano (paso 3): tres por variante y un cuarto opcional, el `bankAccountId`.

Nada cobra por existir. No hay VPC ni NAT, ni Secrets Manager, ni concurrencia aprovisionada, ni concurrencia reservada salvo que se pida, y los registros de todas las funciones se guardan 7 días.

Todo vive en la región del despliegue. Ningún stack usa Lambda@Edge, certificados de ACM, AWS WAF, réplicas ni referencias entre regiones: el sitio sale por el dominio `cloudfront.net` con el certificado por defecto de CloudFront y la reescritura de rutas es una función de CloudFront. Una prueba de `infra/test/stacks.test.ts` lo comprueba en las dos variantes y falla si alguien escribe una región a mano.

### Disponibilidad en el plan gratuito

Consultado el 10 de diciembre de 2026. Todos los servicios de la tabla están en la lista de servicios del plan gratuito: [Supported AWS services for Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html). Parameter Store no aparece por separado: entra como parte de AWS Systems Manager, que sí está en la lista. La política que lo aplica permite completos `dynamodb`, `lambda`, `cloudfront`, `cognito-idp`, `scheduler`, `apigateway` y `s3`: [Managed policies for your organization](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html).

Tres límites del plan gratuito que sí nos tocan:

- No admite Lambda@Edge ni funciones entre regiones («Multi-Region or cross-Region features are not supported for any services», en la misma lista de servicios). Fiado no los usa.
- La región no se elige: AWS la asigna según el país de la dirección de contacto y no se puede cambiar. A México le toca `us-east-2` (Ohio): [AWS Regions for your projects](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html). Los recursos regionales solo se pueden crear ahí. La política de la cuenta deja pasar `us-east-1` y `us-west-2` únicamente para los servicios globales (por ejemplo, la API de CloudFront), no para crear recursos.
- Con CloudFront no están disponibles las funciones que crearían recursos fuera de la región, como AWS WAF (misma página de regiones). Fiado no las usa.
- El plan termina a los 6 meses o al agotarse los créditos, lo que pase primero. Ahí AWS suspende la cuenta, guarda los datos 90 días y después los borra: [AWS Free Tier FAQs](https://aws.amazon.com/free/free-tier-faqs/). Mientras no se pase al plan de pago no hay ningún cargo.

Un punto sin confirmar en la documentación: la tabla se declara como `AWS::DynamoDB::GlobalTable` con una sola réplica, y el plan gratuito no admite funciones entre regiones. Con una sola región no debería contar como tal. `FiadoData` es el primer stack en desplegarse, así que si AWS lo rechaza se sabe en el primer minuto y sin haber creado nada más.

## Costo mensual estimado

Supuestos: unos 300 llamados a la API al día (9,000 al mes), región `us-east-2`, precios de lista en dólares consultados el 10 de diciembre de 2026 en las páginas citadas (la estimación se hizo con las tarifas del este de Estados Unidos; antes de usarla para otra cosa, confirma en cada página que Ohio tenga la misma). Las cifras son por variante. En el plan gratuito todo sale de los créditos; no se cobra nada.

| Servicio | Uso al mes | Costo estimado | Fuente |
| --- | --- | --- | --- |
| Parameter Store | 3 o 4 parámetros estándar | 0.00 (los parámetros estándar no tienen cargo; se cifran con la llave administrada por AWS, sin costo) | [Precios](https://aws.amazon.com/systems-manager/pricing/) |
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

Secrets Manager cobra 0.40 dólares por secreto al mes aunque nadie use la aplicación: 3.20 entre las dos variantes ([precios](https://aws.amazon.com/secrets-manager/pricing/)). Los parámetros estándar de Parameter Store no tienen cargo. A cambio, CloudFormation no crea parámetros cifrados, así que todos se crean a mano, incluida la llave de enlaces.

## Antes de empezar

En el equipo desde el que se despliega:

- Node.js 22 y Python 3.12 o posterior con `pip`. La versión local no tiene que ser la de las funciones (3.13): `pip` baja los paquetes para esa versión. En Windows no importa que `python3` sea el alias de la Microsoft Store; se usa `python` o `py`.
- AWS CLI 2.32.0 o posterior, que es la primera con `aws login`. Se comprueba con `aws --version` y `aws login help`.
- La CLI de CDK no se instala aparte: `npm ci` en `infra/` trae la 2.1149 o posterior y se usa con `npx cdk`.
- Docker no hace falta para desplegar. Las funciones son Python sobre ARM64 y CDK arma su capa de dependencias con el `pip` del equipo, que descarga paquetes ya compilados para Linux ARM64 (`manylinux2014_aarch64`) desde cualquier sistema, también Windows en x86. Si una dependencia no publica ese paquete, `pip` falla en vez de compilar. Docker solo entra como respaldo cuando el equipo no tiene Python, y ahí sí haría falta la emulación de ARM64.
- El repositorio clonado y al día con `main`.
- De pey, a la mano pero fuera del repositorio: la API key de la cuenta de prueba, con su cuenta bancaria vinculada y activa en el portal. El `bankAccountId` no hace falta (paso 3).

## 1. Crear la cuenta de AWS y entrar desde la terminal

1. Crea la cuenta en [aws.amazon.com/free](https://aws.amazon.com/free/) y elige el plan gratuito (Free plan). Los pasos están en [Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/sign-in-new.html). Pide una tarjeta: AWS retiene 1 dólar de 3 a 5 días para verificarla y no cobra nada mientras la cuenta siga en ese plan.
2. Usa una dirección de contacto en México. Con ella AWS asigna la región `us-east-2` (Ohio). Confírmala en [AWS Settings](https://settings.aws.com): «Project», «Overview», «Additional Info», «Region».
3. Activa la verificación en dos pasos en AWS Settings ([Manage multi-factor authentication](https://docs.aws.amazon.com/accounts/latest/reference/register-mfa-devices.html)). Esta cuenta no tiene usuario raíz.
4. Obtén las credenciales de la terminal como se explica abajo.
5. Revisa la cuota de ejecuciones simultáneas de Lambda:

   ```bash
   aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions
   ```

   En cuentas nuevas se han visto cuotas de 10, y AWS exige dejar un mínimo sin reservar (100 con la cuota normal de 1,000: [Configuring reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html)). Por eso la concurrencia reservada de la función pública vale 0 por defecto (`DEFAULT_PUBLIC_CONCURRENCY` en `infra/lib/api-stack.ts`): con cualquier otro valor el primer despliegue fallaría. La cuota de 10 alcanza para la escala del hackatón. Si más adelante sube, se reserva agregando `-c publicConcurrency=<n>` a cada `cdk deploy`.

### Credenciales para la CLI de AWS y de CDK

En esta cuenta no se crean llaves de acceso ni usuarios: la terminal recibe credenciales temporales con `aws login`, que abre el navegador y usa la misma sesión con la que entras a la consola. `aws configure sso` no aplica, porque IAM Identity Center no se puede configurar en este tipo de cuenta mientras no se activen las funciones avanzadas ([lista de servicios](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html)).

1. Inicia sesión en un perfil con nombre. En el navegador, elige la sesión del proyecto de Fiado:

   ```bash
   aws login --profile fiado
   ```

   En un equipo sin navegador: `aws login --profile fiado --remote`.

2. Fija la región del perfil y úsalo en esa terminal. En PowerShell:

   ```powershell
   aws configure set region us-east-2 --profile fiado
   $env:AWS_PROFILE = "fiado"
   ```

   En bash, la segunda línea es `export AWS_PROFILE=fiado`.

3. Comprueba la cuenta y la región. La segunda línea debe decir `us-east-2`:

   ```bash
   aws sts get-caller-identity
   aws configure get region
   ```

La sesión dura hasta 12 horas y la CLI renueva sola las credenciales; AWS puede renovar el acceso hasta por 90 días antes de pedir de nuevo el navegador. Para salir: `aws logout --profile fiado`. Fuentes: [Login for AWS local development using console credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html) y [Connect an AI coding tool](https://docs.aws.amazon.com/accounts/latest/reference/connect-ai-coding-tool.html).

La CLI de CDK usa los mismos perfiles y el mismo orden de credenciales que la CLI de AWS ([Configure security credentials for the AWS CDK CLI](https://docs.aws.amazon.com/cdk/v2/guide/configure-access.html)). Lee las credenciales de `aws login` desde la versión 2.1034.0, según el [reporte en su repositorio](https://github.com/aws/aws-cdk-cli/issues/972); `infra/package.json` pide 2.1149 o posterior. La documentación de AWS advierte que las herramientas externas pueden no leer estas credenciales. Si `cdk` dice que no encuentra credenciales, agrega a `~/.aws/config` un perfil que se las pida a la CLI de AWS y úsalo con `AWS_PROFILE=fiado-cdk`:

```ini
[profile fiado-cdk]
credential_process = aws configure export-credentials --profile fiado --format process
region = us-east-2
```

### Plan B: un usuario de IAM temporal

Solo si `aws login` no funciona en tu equipo. No lo hemos probado en este tipo de cuenta: IAM está en la lista de servicios del plan gratuito, pero la documentación no dice si la cuenta deja crear usuarios con llaves de acceso. Si la consola lo rechaza, no actives las funciones avanzadas para conseguirlo: despliega desde CloudShell (abajo).

1. En la consola, IAM, «Users», «Create user»: nombre `fiado-deployer`, sin acceso a la consola, con la política `AdministratorAccess` (CDK crea roles de IAM y necesita permisos amplios).
2. En el usuario, «Security credentials», «Create access key», uso «Command Line Interface». La llave secreta se muestra una sola vez.
3. Guárdala en un perfil. El comando pide los dos valores sin mostrarlos en el historial; nunca los pegues en un archivo del repositorio ni en un chat:

   ```bash
   aws configure --profile fiado
   ```

   Región `us-east-2`, formato `json`. Después, `AWS_PROFILE=fiado` como en el paso 2 de arriba y la misma comprobación con `aws sts get-caller-identity`.

4. Al terminar el despliegue, borra la llave y el usuario:

   ```bash
   aws iam list-access-keys --user-name fiado-deployer --query "AccessKeyMetadata[].AccessKeyId"
   aws iam delete-access-key --user-name fiado-deployer --access-key-id <ID_DE_LA_LLAVE>
   aws iam detach-user-policy --user-name fiado-deployer --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
   aws iam delete-user --user-name fiado-deployer
   ```

   Los últimos dos comandos ya no pueden correr con la llave borrada: hazlos desde la consola o con `aws login`. Borra también el perfil de `~/.aws/credentials`.

### La región de CDK

`infra/bin/app.ts` toma la cuenta y la región de `CDK_DEFAULT_ACCOUNT` y `CDK_DEFAULT_REGION`. Esas variables no se escriben a mano: la CLI de CDK las calcula en cada comando a partir de `AWS_DEFAULT_REGION` o, si no existe, de la región del perfil activo ([Specify Region and other configuration](https://docs.aws.amazon.com/cdk/v2/guide/cli.html#cli-environment)). `CDK_DEFAULT_REGION` debe valer `us-east-2`: con cualquier otra región la política de la cuenta rechaza el despliegue. Si `aws configure get region` no dice `us-east-2`, repite el paso 2 de arriba o define `AWS_DEFAULT_REGION=us-east-2` en la terminal.

### Otra opción: desplegar desde CloudShell

[AWS CloudShell](https://docs.aws.amazon.com/cloudshell/latest/userguide/vm-specs.html) es una terminal dentro de la consola que ya trae credenciales, AWS CLI, Node.js, Python, Git y la CLI de CDK, y está en la lista de servicios del plan gratuito. Evita instalar y configurar la CLI, pero para Fiado no es lo más simple:

- El repositorio es privado: hay que clonarlo ahí con un token de GitHub.
- Solo `$HOME` se conserva entre sesiones y mide 1 GB; el equipo tiene 1 vCPU y 2 GiB de memoria. Compilar el sitio e instalar las dependencias de `web/` e `infra/` puede no caber o tardar mucho. No lo hemos probado.
- La documentación no fija las versiones instaladas: revisa `node --version` (hace falta la 22) y `python3 --version` antes de empezar.

Recomendamos `aws login` en el equipo donde ya está el repositorio. Si se usa CloudShell, ábrelo con la consola en `us-east-2` y sigue desde el paso 2 sin cambios.

## 2. Preparar CDK

1. Compila el sitio e instala las dependencias de la infraestructura:

   ```bash
   cd web
   npm ci
   npm run build
   cd ../infra
   npm ci
   ```

2. Prepara la cuenta para CDK. Se hace una sola vez, y en `us-east-2`: es la única región donde esta cuenta puede crear recursos, y Fiado no necesita ninguna otra.

   ```bash
   npx cdk bootstrap aws://<ID_DE_CUENTA>/us-east-2
   ```

   El número de cuenta es el que mostró `aws sts get-caller-identity`. No prepares `us-east-1`: no hay certificados ni Lambda@Edge que lo pidan.

3. Comprueba que las dos variantes sintetizan:

   ```bash
   npm run synth
   npm run synth:demo
   ```

## 3. Crear los secretos a mano

Los secretos son parámetros cifrados (`SecureString`) de Parameter Store. No pertenecen a ningún stack y ningún valor pasa por el repositorio ni por CDK. Se crean antes de desplegar, con la llave de cifrado por defecto de la cuenta (sin `--key-id`).

Cada variante tiene los suyos: la normal bajo `/fiado/main/` y la demostración bajo `/fiado/tienda-de-demostracion/`. Si la tienda normal se despliega con otro `storeId`, la ruta es `/fiado/<storeId>/`.

1. La API key de pey, para la tienda normal. El valor se escribe o se pega cuando la terminal lo pide, sin que se vea y sin que quede en el historial: ahí solo queda el nombre de la variable. En PowerShell:

   ```powershell
   $s = Read-Host "API key de pey" -AsSecureString; $v = [System.Net.NetworkCredential]::new("", $s).Password
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-api-key --value $v
   Remove-Variable s, v
   ```

   En bash:

   ```bash
   read -rs -p "API key de pey: " V && aws ssm put-parameter --type SecureString --name /fiado/main/pey-api-key --value "$V"; unset V
   ```

   La cuenta que recibe los cobros no se configura aquí: es la cuenta CoDi vinculada a la API key en el portal de pey. Ver «La cuenta que recibe los cobros», abajo.

2. La llave con la que se firman los enlaces de Mi cuenta. Es un valor al azar que nadie necesita ver. En PowerShell:

   ```powershell
   aws ssm put-parameter --type SecureString --name /fiado/main/link-signing-key --value ((1..2 | ForEach-Object { [guid]::NewGuid().ToString("N") }) -join "")
   ```

   En bash:

   ```bash
   aws ssm put-parameter --type SecureString --name /fiado/main/link-signing-key --value "$(openssl rand -hex 32)"
   ```

   Cambiarla después anula todos los enlaces de Mi cuenta y de comprobantes ya compartidos.

3. Repite los pasos 1 y 2 para la demostración (la cuenta que recibe los cobros se resuelve igual), cambiando `/fiado/main/` por `/fiado/tienda-de-demostracion/`. Usa una llave de enlaces distinta.

4. Comprueba los nombres. Esto no muestra ningún valor:

   ```bash
   aws ssm get-parameters-by-path --path /fiado --recursive --query "Parameters[].Name"
   ```

Otra forma de no dejar rastro en la terminal es crear los parámetros desde la consola de AWS: Systems Manager, «Parameter Store», «Create parameter», tipo «SecureString». La llave de enlaces del paso 2 se genera dentro del propio comando, así que su valor tampoco queda en el historial.

Para cambiar un valor, el mismo comando con `--overwrite`. Las funciones leen el parámetro al ejecutarse y lo guardan cinco minutos en memoria: no hace falta volver a desplegar.

### La cuenta que recibe los cobros

El parámetro `pey-bank-account-id` es opcional y lo normal es no crearlo. Sin él, Fiado no manda `bankAccountId` y pey deposita en la cuenta CoDi vinculada a la API key, que es la que se ve activa en el portal. Así lo define pey para `POST /codi/qr` y `POST /codi/pn`: «When omitted, the payment goes to the CoDi payment account linked to your API key» ([especificación OpenAPI](https://docs.pey.mx/openapi.json), versión 2026-10-20).

El identificador de la cuenta que muestra el portal de pey no sirve aquí. La API solo reconoce las cuentas registradas con esa misma API key por `POST /bank-account`; con cualquier otro identificador, crear un cobro responde 404 `BANK_ACCOUNT_NOT_FOUND` (visto en la primera prueba real, el 11 de diciembre de 2026).

El parámetro solo se llena con un `id` devuelto por `POST /bank-account` de la API, y cuando esa cuenta ya tiene `codiStatus: ACTIVE`:

```bash
read -rs -p "bankAccountId: " V && aws ssm put-parameter --type SecureString --name /fiado/main/pey-bank-account-id --value "$V"; unset V
```

Si ya lo creaste con el identificador del portal, bórralo. La función tarda hasta cinco minutos en dejar de usar el valor anterior:

```bash
aws ssm delete-parameter --name /fiado/main/pey-bank-account-id
```

Un parámetro que no existe, vacío o con el valor `PENDIENTE` cuenta como no configurado. Un error de permisos o de red al leerlo sí es una falla: el cobro no se crea. Cada función deja en su registro, una vez por arranque, cuál usa: `cuenta vinculada a la API key` o `bankAccountId configurado`, sin el identificador.

El secreto del webhook es otro parámetro y se crea en el paso 5, porque pey lo muestra una sola vez al registrar la dirección. Mientras no exista, el webhook responde 503 y lo demás funciona.

## 4. Desplegar la variante normal

Los comandos de `cdk` de aquí en adelante se corren en `infra/`.

La dirección del sitio no existe hasta el primer despliegue, y la API la necesita para aceptar solo ese origen. Por eso son dos pasadas.

La forma corta hace las dos pasadas sola. Desde la raíz del repositorio:

```bash
npm run deploy -- --store-name "<NOMBRE_DEL_NEGOCIO>"
```

`scripts/deploy.mjs` comprueba las credenciales, que la región sea `us-east-2` y que la cuenta esté preparada (paso 2); compila el sitio; despliega; lee `SiteUrl` y vuelve a desplegar con `webUrl`. En los despliegues siguientes toma `webUrl` del sitio que ya existe y hace una sola pasada. No toca secretos. Acepta `-c clave=valor` para los contextos opcionales, `--dry-run` para ver los comandos de `cdk` sin ejecutarlos y `--yes` para no confirmar a mano los cambios de IAM. Las salidas se vuelven a ver cuando haga falta con `npm run outputs`.

Los pasos 1 a 3 que siguen son lo mismo a mano. Si usaste el comando, pasa al 4.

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

El contexto no se guarda entre despliegues: cada `cdk deploy` posterior debe repetir los mismos `-c`. Si falta `webUrl`, CORS vuelve a quedar abierto. Los contextos opcionales (`peyApiKeyId`, `storeTimezone`, `minPartialCents`, `peyWebhookSecretFormat`, `publicConcurrency`) están descritos en el [operacion.md](operacion.md#puesta-en-marcha-con-pey).

El alta de tiendas nuevas con su propia CLABE nace apagada. Se enciende con `-c selfServiceStores=true` (abre el registro propio en Cognito y agrega una función con su programador y sus permisos en FiadoApi) y se apaga desplegando sin ese contexto. Lo que hace y sus límites están en el [operacion.md](operacion.md#alta-de-tiendas-nuevas-con-su-propia-clabe).

### Cabeceras de seguridad y política de contenido

CloudFront agrega a todas las respuestas del sitio `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` y una `Permissions-Policy` que niega cámara, micrófono, ubicación, pagos y USB (el sitio dibuja los códigos QR, no los lee). Es una política de cabeceras de respuesta de CloudFront: sin costo fijo, sin Lambda@Edge y en la región del despliegue.

La política de contenido (CSP) solo deja que el sitio hable consigo mismo, con la API de esta instalación y con el punto de acceso de Cognito de la región; las dos direcciones salen de los stacks. Por defecto viaja en `Content-Security-Policy-Report-Only`: el navegador avisa en la consola de lo que bloquearía, sin bloquear nada. El contexto `contentSecurityPolicy` lo cambia:

- `-c contentSecurityPolicy=enforce`: la política se aplica. Antes de usarlo, entra con una cuenta real, haz un cobro y revisa que la consola del navegador no muestre avisos de `Content-Security-Policy-Report-Only`.
- `-c contentSecurityPolicy=off`: no se manda.

Como todo contexto, se repite en cada despliegue.

Lo que no existe responde con la página 404 del sitio (`404.html`) y estado 404. El sitio se sube en dos partes. Los archivos de `/_next/static/` llevan el hash de su contenido en el nombre y van con `Cache-Control: public, max-age=31536000, immutable`. Todo lo demás (páginas, service worker, manifiesto, íconos, `config.json`) va con `no-cache`: el navegador pregunta siempre si cambió, de modo que un despliegue nuevo se ve de inmediato.

## 5. Registrar el webhook en pey

El orden importa: cada API key de pey admite un solo webhook y su secreto aparece una sola vez.

1. Entra a [portal.pey.mx/developers](https://portal.pey.mx/developers), abre el engrane de la API key, pega `<PEY_WEBHOOK_URL>` y elige «Crear Webhook».
2. Copia el secreto que muestra el portal y crea su parámetro enseguida:

   ```powershell
   $s = Read-Host "Secreto del webhook" -AsSecureString; $v = [System.Net.NetworkCredential]::new("", $s).Password
   aws ssm put-parameter --type SecureString --name /fiado/main/pey-webhook-secret --value $v
   Remove-Variable s, v
   ```

   En bash:

   ```bash
   read -rs -p "Secreto del webhook: " V && aws ssm put-parameter --type SecureString --name /fiado/main/pey-webhook-secret --value "$V"; unset V
   ```

3. Mientras ese parámetro no exista, la ruta responde 503 y no guarda nada. Si la firma falla con el secreto ya cargado, revisa el formato en el [operacion.md](operacion.md#formato-del-secreto-del-webhook).

## 6. Crear la cuenta de la dueña de la tienda normal

El grupo de usuarios no tiene registro abierto. La primera cuenta se crea a mano:

```bash
aws cognito-idp admin-create-user --user-pool-id <USER_POOL_ID> --username <CORREO_DE_LA_DUENA> --user-attributes Name=email,Value=<CORREO_DE_LA_DUENA> Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id <USER_POOL_ID> --username <CORREO_DE_LA_DUENA> --group-name owner
```

Cognito manda al correo una contraseña temporal, que se cambia al entrar por primera vez. Para un empleado, lo mismo con otro correo y el grupo `employee`:

```bash
aws cognito-idp admin-create-user --user-pool-id <USER_POOL_ID> --username <CORREO_DEL_EMPLEADO> --user-attributes Name=email,Value=<CORREO_DEL_EMPLEADO> Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id <USER_POOL_ID> --username <CORREO_DEL_EMPLEADO> --group-name employee
```

Son cuentas de prueba: usa buzones tuyos a los que sí llegue el correo (por ejemplo, dos alias de tu propio correo), no datos de otra persona.

## 7. Prueba de humo con un centavo

En pey no hay ambiente de pruebas: el cobro es real, por eso es de $0.01 y con la cuenta de prueba de pey. Los clientes que se anoten son ficticios.

1. Abre `<SITE_URL>` en el teléfono, entra con la cuenta de la dueña y cambia la contraseña temporal. En Android, Chrome ofrece instalar la aplicación.
2. Agrega un cliente ficticio (por ejemplo, «Chela Robles», celular `5500000101`) y anótale un fiado de $0.01.
3. En la cuenta del cliente elige cobrar con el código QR. Debe aparecer el código de CoDi y la pantalla queda esperando.
4. Paga el código desde la aplicación de un banco con CoDi.
5. Sin tocar nada, la pantalla debe pasar a «Pagado» y la nota quedar saldada: eso es el webhook de pey llegando a `<PEY_WEBHOOK_URL>`. Revisa también que el pago aparezca en el corte.
6. Si en un minuto no cambia, usa «Verificar el pago de $0.01» en la pantalla del cobro, que le pregunta a pey y aplica el mismo pago. Si eso sí lo salda, el problema está en el webhook: que el parámetro `pey-webhook-secret` exista (paso 5), que su formato sea el correcto y que la dirección registrada en pey sea la de las salidas. Un aviso que no se pudo aplicar aparece en «Por revisar».

Anota tres cosas de esta primera prueba, que no se pueden saber antes: si el banco acepta cobrar un centavo, cuánto tardó el aviso de pey y cómo llegó `metadata.externalMetadata` (se ve en los registros de la función del webhook, en CloudWatch).

La misma prueba sin la aplicación, directo contra pey, está en el [operacion.md](operacion.md#primera-prueba-real).

## 8. Suscribirse a las alarmas

El tema de SNS de las alarmas nace sin suscriptores. Con la salida `FiadoApi.AlarmTopicArn`:

```bash
aws sns subscribe --topic-arn <ALARM_TOPIC_ARN> --protocol email --notification-endpoint <TU_CORREO>
```

SNS manda un correo de confirmación: mientras no abras su enlace, la suscripción queda pendiente y no llega ningún aviso. Se comprueba con `aws sns list-subscriptions-by-topic --topic-arn <ALARM_TOPIC_ARN>`. El correo no se escribe en el repositorio. Los avisos por correo no tienen cuota fija y los primeros 1,000 al mes son gratis ([precios de SNS](https://aws.amazon.com/sns/pricing/)). La demostración tiene su propio tema (`FiadoDemoApi.AlarmTopicArn`); suscribirlo es opcional.

## 9. Desplegar la variante de demostración

Son otros stacks, otra tabla, otro grupo de usuarios y otro sitio. `storeName` y `storeId` no aplican: el negocio es siempre `tienda-de-demostracion`.

   La forma corta, desde la raíz del repositorio, hace los pasos 1 a 3 (las salidas se ven después con `npm run outputs:demo`):

   ```bash
   npm run deploy:demo -- -c demoDailyChargeLimit=200
   ```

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

## 10. Crear las cuentas de prueba del jurado

Desde la raíz del repositorio, con el grupo de usuarios de `FiadoDemoAuth`:

```bash
npm run demo:accounts -- --user-pool-id <USER_POOL_ID_DE_LA_DEMOSTRACION>
```

- Crea dos cuentas: `duena@demo.fiado.example` y `empleado@demo.fiado.example`. Se cambian con `--owner-email` y `--employee-email`.
- Pide las contraseñas por entrada estándar, primero la de la dueña y después la del empleado: al menos 10 caracteres, con una minúscula y un número, distintas entre sí. No se muestran, no se guardan y no viajan por correo.
- Volver a correrlo cambia las contraseñas.
- Entrega al jurado la dirección del sitio de demostración y las dos contraseñas por un canal aparte. No van en el repositorio, en el video ni en la descripción pública.

La demostración se restablece sola cada noche a las 3:00 (hora de la Ciudad de México) y la dueña puede restablecerla desde Cuenta.

### Datos de ejemplo en la tienda normal

Para que la tienda normal no se vea vacía ante el jurado, `npm run seed:jurado -- --user-pool-id <USER_POOL_ID_DE_LA_TIENDA_NORMAL>` carga a los seis clientes ficticios de «Tienda El Girasol» sin tocar lo que ya hay y sin registrar pagos. El detalle está en [operacion.md](operacion.md#datos-de-ejemplo-para-el-jurado-en-la-tienda-real).

## 11. Revisión final

- [ ] `/health` responde en las dos variantes.
- [ ] La prueba de humo del paso 7 saldó la nota de un centavo.
- [ ] La suscripción al tema de alarmas está confirmada.
- [ ] El jurado entra con las dos cuentas de la demostración y el pago simulado salda la nota.
- [ ] `webUrl` quedó puesto en las dos variantes: el despliegue ya no muestra la advertencia de CORS.
- [ ] En la consola de facturación, los créditos bajan centavos al día, no dólares.

Las pruebas reales que siguen (teléfono, pey con un centavo) están en el [operacion.md](operacion.md#primera-prueba-real).

## Para no pagar

Mientras la cuenta siga en el plan gratuito no hay ningún cargo: todo sale de los créditos y, cuando se acaban o pasan 6 meses, la cuenta se cierra en vez de cobrar ([Choosing a plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html)). Lo único que puede generar un cobro es salir de ese plan, y no tiene regreso. Consultado el 10 de diciembre de 2026.

- **No pases al plan de pago.** Está en AWS Settings, «Billing», «Upgrade», y la consola lo ofrece como «Upgrade plan». No se puede deshacer y, a partir de ahí, se paga lo que rebase los créditos: [Upgrade your account in AWS Settings](https://docs.aws.amazon.com/accounts/latest/reference/upgrade-account.html).
- **No unas la cuenta a AWS Organizations ni montes AWS Control Tower.** Unirse a una organización o crear una zona de aterrizaje de Control Tower pasa la cuenta al plan de pago en automático. Lo mismo hacen unirse a AWS Partner Network, firmar un contrato de servicios profesionales o un Enterprise Agreement, comprar una suscripción de equipo de AWS Skill Builder y declarar la cuenta como HIPAA o SEC (misma página de «Choosing a plan»). No aceptes invitaciones a organizaciones de otras cuentas.
- **No actives las funciones avanzadas** («Explore advanced features» en AWS Settings). Exigen pasar antes al plan de pago, no se pueden revertir y quitan los límites de gasto: [Activate advanced AWS features](https://docs.aws.amazon.com/accounts/latest/reference/activate-advanced-features.html). Fiado no necesita nada de lo que agregan (más regiones, IAM Identity Center propio, políticas de la organización).
- **No agregues a Fiado nada fuera de la lista de servicios del plan.** La cuenta lo rechaza, y la salida que ofrece la consola es pasar al plan de pago.
- **Revisa el saldo de créditos cada pocos días.** El saldo y los días que quedan aparecen en el recuadro «Cost and Usage» del inicio de la consola y en el inicio de «Billing and Cost Management». AWS también avisa por correo. Desde la terminal, sin costo ([AWS Free Tier FAQs](https://aws.amazon.com/free/free-tier-faqs/)):

  ```bash
  aws freetier get-account-plan-state
  ```

  Con el uso estimado arriba, los créditos deben bajar centavos al día. Si bajan dólares, algo quedó de más: revisa el paso 7 de «Borrarlo todo al final».

### Qué pasa a los 6 meses

El plan gratuito termina a los 6 meses de crear la cuenta o al agotarse los créditos, lo que pase primero, y no se puede extender. Ese día:

1. La cuenta se cierra sola y se pierde el acceso a los recursos y a los datos. Fiado deja de responder: el sitio, la API y el webhook.
2. AWS conserva el contenido 90 días. En ese plazo la única forma de recuperar el acceso es pasar al plan de pago.
3. Pasados los 90 días, AWS borra la cuenta y todo lo que contiene de forma permanente.

Fuentes: «Choosing a plan» y «AWS Free Tier FAQs», enlazadas arriba.

Antes de esa fecha, anótala (fecha de creación de la cuenta más 6 meses) y haz dos cosas: borra los webhooks en el portal de pey, para que no sigan llamando a una dirección que ya no existe, y sigue «Borrarlo todo al final». Si para entonces hay datos que conservar, expórtalos antes: después del cierre no hay forma de sacarlos sin pagar.

## 12. Borrarlo todo al final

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

8. Si la cuenta ya no se va a usar, ciérrala en [AWS Settings](https://settings.aws.com): primero el proyecto y después «Project», «Actions», «Close management account» ([Close your account in AWS Settings](https://docs.aws.amazon.com/accounts/latest/reference/close-account-new-experience.html)). Se puede reabrir durante 90 días. Es lo único que garantiza que no quede nada.
