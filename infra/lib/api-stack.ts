import {
  Annotations,
  CfnOutput,
  Duration,
  Stack,
  type StackProps,
  TimeZone,
} from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import * as sns from "aws-cdk-lib/aws-sns";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { weekLogGroup } from "./log-group";
import { PYTHON_ARCHITECTURE, PYTHON_RUNTIME, pythonDependenciesLayer } from "./python-layer";

/**
 * Los secretos de una instalación (el `bankAccountId` es opcional). Son parámetros `SecureString` de
 * Parameter Store, bajo `/fiado/<storeId>/`. Se crean a mano: CloudFormation no
 * crea parámetros cifrados, y así ningún valor pasa por CDK ni por una plantilla.
 */
export const SECRET_PARAMETERS = {
  peyApiKey: "pey-api-key",
  peyWebhookSecret: "pey-webhook-secret",
  peyBankAccountId: "pey-bank-account-id",
  linkSigningKey: "link-signing-key",
} as const;

/** Nombre completo del parámetro de un secreto para un negocio. */
export function secretParameterName(
  storeId: string,
  secret: (typeof SECRET_PARAMETERS)[keyof typeof SECRET_PARAMETERS],
): string {
  return `/fiado/${storeId}/${secret}`;
}

/**
 * Concurrencia reservada de la Lambda pública cuando no se pide otra: 0, sin
 * reservar. AWS exige dejar un mínimo de ejecuciones sin reservar (100 con la
 * cuota normal de 1,000) y una cuenta nueva puede traer una cuota de 10, así
 * que reservar ahí hace fallar el primer despliegue. Se sube al desplegar con
 * `-c publicConcurrency=<n>` cuando la cuota de la cuenta lo permita.
 */
export const DEFAULT_PUBLIC_CONCURRENCY = 0;

export interface ApiStackProps extends StackProps {
  readonly table: dynamodb.ITableV2;
  readonly userPool: cognito.IUserPool;
  readonly userPoolClient: cognito.IUserPoolClient;
  /** Carpeta con el paquete Python `fiado` (services/src). */
  readonly servicesSourcePath: string;
  /** Carpeta con el requirements.txt de la capa (services/layer). */
  readonly layerRequirementsPath: string;
  /** Identificador del negocio de esta instalación. */
  readonly storeId: string;
  /** Cómo leer el secreto del webhook cuando no trae prefijo `whsec_`. */
  readonly webhookSecretFormat: "base64" | "text";
  /** Nombre del negocio que muestra la aplicación. */
  readonly storeName?: string;
  /**
   * Identificador (no secreto) de la llave de pey de esta instalación. Con él,
   * un aviso firmado que venga de otra llave va a la bandeja de excepciones.
   */
  readonly peyApiKeyId?: string;
  /**
   * Dirección HTTPS del sitio. A ella vuelve el cliente tras pagar un link y es
   * el único origen que CORS acepta. Sin ella, CORS queda abierto con una
   * advertencia: el despliegue real debe darla.
   */
  readonly webUrl?: string;
  /**
   * Concurrencia reservada de la Lambda pública (Mi cuenta). La separa de la
   * API del negocio. Sin valor vale DEFAULT_PUBLIC_CONCURRENCY; con 0 no
   * reserva nada.
   */
  readonly publicConcurrency?: number;
  /** Zona horaria del negocio (nombre IANA). Sin ella, America/Mexico_City. */
  readonly storeTimezone?: string;
  /** Abono mínimo de la instalación, en centavos. Sin él, el de la especificación ($10.00). */
  readonly minPartialCents?: number;
  /**
   * Solo en el despliegue de la tienda de demostración. Con él las funciones
   * reciben `DEMO_MODE`, existen las rutas de pago simulado y de restablecer, y
   * la función del restablecimiento nocturno. Sin él, nada de eso se crea.
   */
  readonly demo?: DemoSettings;
  /**
   * Interruptor `selfServiceStores`: alta de tiendas nuevas con su propia CLABE.
   * Apagado por omisión. Encendido, las funciones reciben `SELF_SERVICE_STORES`,
   * existe la ruta del alta y la función que pregunta a pey por las cuentas en
   * trámite. Apagado, nada de eso se crea.
   */
  readonly selfServiceStores?: boolean;
}

export interface DemoSettings {
  /** Celulares a los que sí sale la solicitud al celular. Vacía: a ninguno. */
  readonly pushAllowlist: readonly string[];
  /** Tope diario de cobros nuevos de la demostración. */
  readonly dailyChargeLimit: number;
}

/** El único negocio de un despliegue de demostración (igual que en services). */
export const DEMO_STORE_ID = "tienda-de-demostracion";
export const DEMO_STORE_NAME = "Tienda El Girasol";
export const DEFAULT_DEMO_DAILY_CHARGE_LIMIT = 200;
/** Hora local a la que la demostración se restablece sola cada noche. */
export const DEMO_RESET_HOUR = 3;
export const DEMO_RESET_TIMEZONE = "America/Mexico_City";

/** Rutas de la Lambda de API que solo existen en la demostración. */
export const DEMO_API_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.POST, "/api/charges/{id}/simulate-payment"],
  [apigwv2.HttpMethod.POST, "/api/demo/reset"],
];
/** Rutas de la Lambda pública que solo existen en la demostración. */
export const DEMO_PUBLIC_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.POST, "/public/charges/{id}/simulate"],
];

/** Rutas de la Lambda de API que solo existen con el alta de tiendas encendida. */
export const STORES_API_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.POST, "/api/stores"],
];
/** Cada cuánto se pregunta a pey por las cuentas que Banxico aún no activa. */
export const BANK_ACCOUNTS_RATE_MINUTES = 30;

/** Espacio de nombres de las métricas propias (lo fija `EmfTelemetry` en services). */
export const METRICS_NAMESPACE = "Fiado";

/** Rutas de la Lambda de API. Todas exigen token de Cognito. */
export const API_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.GET, "/api/me"],
  [apigwv2.HttpMethod.GET, "/api/customers"],
  [apigwv2.HttpMethod.POST, "/api/customers"],
  [apigwv2.HttpMethod.PUT, "/api/customers/{id}/credit-limit"],
  [apigwv2.HttpMethod.GET, "/api/customers/{id}/debts"],
  [apigwv2.HttpMethod.POST, "/api/debts"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/cancel"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/forgive"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/settle-outside"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/dispute/resolve"],
  [apigwv2.HttpMethod.GET, "/api/disputes"],
  [apigwv2.HttpMethod.POST, "/api/charges"],
  [apigwv2.HttpMethod.GET, "/api/charges/{id}"],
  [apigwv2.HttpMethod.POST, "/api/charges/{id}/verify"],
  [apigwv2.HttpMethod.POST, "/api/charges/{id}/cancel"],
  [apigwv2.HttpMethod.GET, "/api/customers/{id}/receipts"],
  [apigwv2.HttpMethod.GET, "/api/receipts"],
  [apigwv2.HttpMethod.GET, "/api/receipts/{id}"],
  [apigwv2.HttpMethod.GET, "/api/customers/{id}/link"],
  [apigwv2.HttpMethod.POST, "/api/customers/{id}/link/rotate"],
  [apigwv2.HttpMethod.PUT, "/api/customers/{id}/link"],
  [apigwv2.HttpMethod.PUT, "/api/customers/{id}/payday"],
  [apigwv2.HttpMethod.POST, "/api/customers/{id}/payday/push"],
  [apigwv2.HttpMethod.GET, "/api/paydays/today"],
  [apigwv2.HttpMethod.GET, "/api/settings"],
  [apigwv2.HttpMethod.PUT, "/api/settings"],
  [apigwv2.HttpMethod.GET, "/api/summary"],
  [apigwv2.HttpMethod.GET, "/api/dashboard"],
  [apigwv2.HttpMethod.GET, "/api/exceptions"],
  [apigwv2.HttpMethod.POST, "/api/exceptions/{id}/resolve"],
  [apigwv2.HttpMethod.POST, "/api/exceptions/{id}/retry"],
  [apigwv2.HttpMethod.GET, "/api/events"],
];

/**
 * Rutas de la Lambda pública (Mi cuenta). Sin Cognito: quien llama se
 * identifica con el token firmado de su enlace.
 */
export const PUBLIC_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.GET, "/public/account"],
  [apigwv2.HttpMethod.POST, "/public/charges"],
  [apigwv2.HttpMethod.GET, "/public/charges/{id}"],
  [apigwv2.HttpMethod.POST, "/public/charges/{id}/verify"],
  [apigwv2.HttpMethod.POST, "/public/charges/{id}/cancel"],
  [apigwv2.HttpMethod.POST, "/public/debts/{id}/dispute"],
  [apigwv2.HttpMethod.DELETE, "/public/debts/{id}/dispute"],
  [apigwv2.HttpMethod.PUT, "/public/payday"],
  [apigwv2.HttpMethod.GET, "/public/receipts/{id}"],
  [apigwv2.HttpMethod.GET, "/public/receipt"],
];

/** Límite por ruta de `/public`, común a todos los clientes (riesgo aceptado, 19.18). */
export const PUBLIC_ROUTE_THROTTLE = { rateLimit: 10, burstLimit: 20 } as const;
/** Cada cuánto corre el proceso del día de pago. */
export const PAYDAY_RATE_MINUTES = 15;

/**
 * Stack de API: HTTP API y Lambdas en Python. Los secretos viven en Parameter Store.
 *
 * Cada Lambda recibe solo lo que usa: la de webhook lee el secreto del webhook
 * y salda cobros en la tabla, sin acceso a la llave de pey; la de API lee la
 * llave y la cuenta de pey, sin acceso al secreto del webhook.
 */
export class ApiStack extends Stack {
  public readonly httpApi: apigwv2.HttpApi;
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    // --- Secretos: parámetros cifrados que se crean a mano -----------------------
    // Aquí solo van sus nombres y el permiso de leer cada uno. Sin costo fijo.
    const peyApiKey = secretParameterName(props.storeId, SECRET_PARAMETERS.peyApiKey);
    const peyWebhookSecret = secretParameterName(props.storeId, SECRET_PARAMETERS.peyWebhookSecret);
    const peyBankAccountId = secretParameterName(props.storeId, SECRET_PARAMETERS.peyBankAccountId);
    // Cambiarla anula todos los enlaces de Mi cuenta y de comprobantes ya compartidos.
    const linkSigningKey = secretParameterName(props.storeId, SECRET_PARAMETERS.linkSigningKey);
    const grantSecrets = (fn: lambda.Function, ...names: string[]) => {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: names.map((name) =>
            this.formatArn({ service: "ssm", resource: `parameter${name}` }),
          ),
        }),
      );
      // Descifrar solo a través de Parameter Store y solo con su llave administrada.
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["kms:Decrypt"],
          resources: [this.formatArn({ service: "kms", resource: "key", resourceName: "*" })],
          conditions: {
            StringEquals: { "kms:ViaService": `ssm.${this.region}.amazonaws.com` },
            "ForAnyValue:StringEquals": { "kms:ResourceAliases": "alias/aws/ssm" },
          },
        }),
      );
    };

    // --- Lambdas ---------------------------------------------------------------
    const code = lambda.Code.fromAsset(props.servicesSourcePath, {
      exclude: ["**/__pycache__", "**/*.pyc", "*.egg-info"],
    });
    const dependencies = pythonDependenciesLayer(
      this,
      "PythonDependencies",
      props.layerRequirementsPath,
    );
    if (props.demo && props.storeId !== DEMO_STORE_ID) {
      throw new Error(`La demostración solo se despliega para el negocio "${DEMO_STORE_ID}"`);
    }
    // `DEMO_MODE` va en todas las funciones que tocan la tabla: con él, cada una
    // se niega a arrancar si el negocio no es el de demostración.
    const demoMode: Record<string, string> = props.demo ? { DEMO_MODE: "1" } : {};
    if (props.demo && props.selfServiceStores) {
      throw new Error("La demostración no admite el alta de tiendas (selfServiceStores)");
    }
    // Alta de tiendas: con la variable, cada función resuelve el negocio de quien
    // llama (o del cobro) en vez de dar por hecho el de la instalación.
    const selfService: Record<string, string> = props.selfServiceStores
      ? { SELF_SERVICE_STORES: "1" }
      : {};
    // Lo que el negocio configura y leen las funciones que atienden personas o cobran.
    const storeSettings: Record<string, string> = {
      ...(props.storeName ? { STORE_NAME: props.storeName } : {}),
      ...(props.storeTimezone ? { STORE_TIMEZONE: props.storeTimezone } : {}),
      ...(props.minPartialCents ? { MIN_PARTIAL_CENTS: String(props.minPartialCents) } : {}),
      // Reglas de la demostración sobre un cobro nuevo, de cualquier origen.
      ...(props.demo
        ? {
            ...demoMode,
            DEMO_PUSH_ALLOWLIST: props.demo.pushAllowlist.join(","),
            DEMO_DAILY_CHARGE_LIMIT: String(props.demo.dailyChargeLimit),
          }
        : {}),
    };
    const common = {
      runtime: PYTHON_RUNTIME,
      architecture: PYTHON_ARCHITECTURE,
      code,
      memorySize: 512,
    } satisfies Partial<lambda.FunctionProps>;

    const healthFn = new lambda.Function(this, "HealthFunction", {
      ...common,
      logGroup: weekLogGroup(this, "HealthLogs"),
      handler: "fiado.entrypoints.health.handler",
      memorySize: 256,
      timeout: Duration.seconds(5),
      // Solo en la demostración: la ruta de salud lo dice para la página de entrada.
      ...(props.demo ? { environment: { DEMO_MODE: "1" } } : {}),
    });

    const webhookFn = new lambda.Function(this, "WebhookFunction", {
      ...common,
      logGroup: weekLogGroup(this, "WebhookLogs"),
      handler: "fiado.entrypoints.webhook.handler",
      layers: [dependencies],
      timeout: Duration.seconds(10),
      environment: {
        TABLE_NAME: props.table.tableName,
        WEBHOOK_SECRET_ID: peyWebhookSecret,
        // Cómo leer un secreto sin prefijo whsec_: "base64" (estándar) o "text".
        PEY_WEBHOOK_SECRET_FORMAT: props.webhookSecretFormat,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-webhook",
        ...demoMode,
        ...selfService,
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
      },
    });
    // Localiza el cobro (lectura e índice 2) y lo salda en una transacción.
    // Un pago tardío se reparte entre las notas abiertas del cliente, que se
    // leen por el índice 1 y después, en consistente, por lotes.
    grantSecrets(webhookFn, peyWebhookSecret);
    props.table.grant(
      webhookFn,
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
    );

    // La API del negocio: clientes, deudas, cobros y avisos de mostrador.
    const apiFn = new lambda.Function(this, "ApiFunction", {
      ...common,
      logGroup: weekLogGroup(this, "ApiLogs"),
      handler: "fiado.entrypoints.api.handler",
      layers: [dependencies],
      timeout: Duration.seconds(29),
      environment: {
        TABLE_NAME: props.table.tableName,
        PEY_API_KEY_SECRET_ID: peyApiKey,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId,
        LINK_KEY_SECRET_ID: linkSigningKey,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-api",
        ...storeSettings,
        ...selfService,
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
        ...(props.webUrl ? { WEB_URL: props.webUrl } : {}),
      },
    });
    // La llave de enlaces, para armar el enlace que la tienda comparte.
    grantSecrets(apiFn, peyApiKey, peyBankAccountId, linkSigningKey);
    props.table.grant(
      apiFn,
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:GetItem",
      // Lectura consistente, por lotes, de las notas y cobros que señala el índice 1.
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
    );

    // Mi cuenta: lo que el cliente ve y paga con su enlace. Función aparte,
    // con su propia concurrencia si se pide por contexto. Desde «Pagar desde su celular» crea cobros:
    // por eso lee la llave y la cuenta de pey y escribe en la tabla, igual que
    // la API del negocio. Sigue sin conocer el secreto del webhook y sin poder
    // borrar ni recorrer la tabla.
    const publicConcurrency = props.publicConcurrency ?? DEFAULT_PUBLIC_CONCURRENCY;
    const publicFn = new lambda.Function(this, "PublicFunction", {
      ...common,
      logGroup: weekLogGroup(this, "PublicLogs"),
      handler: "fiado.entrypoints.public.handler",
      layers: [dependencies],
      // Crear un cobro llama a pey, que ante un 429 reintenta con espera creciente.
      timeout: Duration.seconds(29),
      ...(publicConcurrency > 0 ? { reservedConcurrentExecutions: publicConcurrency } : {}),
      environment: {
        TABLE_NAME: props.table.tableName,
        LINK_KEY_SECRET_ID: linkSigningKey,
        PEY_API_KEY_SECRET_ID: peyApiKey,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-public",
        ...storeSettings,
        ...selfService,
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
      },
    });
    grantSecrets(publicFn, linkSigningKey, peyApiKey, peyBankAccountId);
    props.table.grant(
      publicFn,
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
      // Contadores de límite, última apertura del enlace y las transacciones
      // que apartan, sueltan o saldan un cobro.
      "dynamodb:UpdateItem",
      // El cobro, su clave de idempotencia y, al revisar un pago, el
      // comprobante y el aviso de mostrador.
      "dynamodb:PutItem",
    );

    // Día de pago: un programador la invoca cada 15 minutos. Avanza fechas y
    // manda las solicitudes automáticas. Crea cobros en pey, así que lee la
    // llave y la cuenta; no conoce el secreto del webhook ni la llave de enlaces.
    // Lo que no se pudo entregar o falló tras los reintentos queda en la cola.
    const paydayFailures = new sqs.Queue(this, "PaydayFailures", {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const paydayFn = new lambda.Function(this, "PaydayFunction", {
      ...common,
      logGroup: weekLogGroup(this, "PaydayLogs"),
      handler: "fiado.entrypoints.payday.handler",
      layers: [dependencies],
      // Un lote llama a pey una vez por cliente; lo que falte sigue en 15 minutos.
      timeout: Duration.minutes(5),
      // La invocación es asíncrona: si la función falla, Lambda reintenta y
      // después deja el evento en la cola de fallos.
      retryAttempts: 1,
      maxEventAge: Duration.minutes(PAYDAY_RATE_MINUTES),
      deadLetterQueue: paydayFailures,
      environment: {
        TABLE_NAME: props.table.tableName,
        PEY_API_KEY_SECRET_ID: peyApiKey,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-payday",
        ...storeSettings,
        ...selfService,
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
      },
    });
    grantSecrets(paydayFn, peyApiKey, peyBankAccountId);
    props.table.grant(
      paydayFn,
      // El índice del día de pago, la corrida del cliente y sus cobros.
      "dynamodb:Query",
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      // El intento (escritura condicional), la fecha siguiente y lo que aparta el cobro.
      "dynamodb:UpdateItem",
      "dynamodb:PutItem",
    );
    new scheduler.Schedule(this, "PaydaySchedule", {
      description: "Fiado: proceso del día de pago",
      schedule: scheduler.ScheduleExpression.rate(Duration.minutes(PAYDAY_RATE_MINUTES)),
      target: new LambdaInvoke(paydayFn, {
        // Si el programador no logra invocar la función, el evento también queda en la cola.
        deadLetterQueue: paydayFailures,
        retryAttempts: 2,
        maxEventAge: Duration.minutes(PAYDAY_RATE_MINUTES),
      }),
    });

    // --- Alta de tiendas -----------------------------------------------------------
    // Nada de este bloque existe con el interruptor apagado.
    if (props.selfServiceStores) {
      // Pregunta a pey por las cuentas en trámite y guarda su estado: así el aviso
      // de «tu cuenta aún no está activa» se quita solo. Lee la llave de pey; no
      // conoce el secreto del webhook ni la llave de enlaces, y no crea cobros.
      const bankAccountsFn = new lambda.Function(this, "BankAccountsFunction", {
        ...common,
        logGroup: weekLogGroup(this, "BankAccountsLogs"),
        handler: "fiado.entrypoints.bank_accounts.handler",
        layers: [dependencies],
        timeout: Duration.minutes(2),
        retryAttempts: 1,
        environment: {
          TABLE_NAME: props.table.tableName,
          PEY_API_KEY_SECRET_ID: peyApiKey,
          STORE_ID: props.storeId,
          POWERTOOLS_SERVICE_NAME: "fiado-bank-accounts",
          ...selfService,
        },
      });
      grantSecrets(bankAccountsFn, peyApiKey);
      // El registro de tiendas en trámite, la tienda y su estado nuevo.
      props.table.grant(bankAccountsFn, "dynamodb:Query", "dynamodb:GetItem", "dynamodb:UpdateItem");
      new scheduler.Schedule(this, "BankAccountsSchedule", {
        description: "Fiado: estado de las cuentas CoDi de las tiendas dadas de alta",
        schedule: scheduler.ScheduleExpression.rate(Duration.minutes(BANK_ACCOUNTS_RATE_MINUTES)),
        target: new LambdaInvoke(bankAccountsFn, { retryAttempts: 2 }),
      });
    }

    // --- Tienda de demostración --------------------------------------------------
    // Nada de este bloque existe en un despliegue normal.
    if (props.demo) {
      // «Restablecer la demostración» borra la partición del negocio de
      // demostración: es el único permiso de borrado de toda la aplicación.
      const resetActions = [
        "dynamodb:Query",
        "dynamodb:BatchWriteItem",
        "dynamodb:DeleteItem",
        "dynamodb:GetItem",
        "dynamodb:BatchGetItem",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
      ];
      props.table.grant(apiFn, "dynamodb:BatchWriteItem", "dynamodb:DeleteItem");
      const demoResetFn = new lambda.Function(this, "DemoResetFunction", {
        ...common,
        logGroup: weekLogGroup(this, "DemoResetLogs"),
        handler: "fiado.entrypoints.demo_reset.handler",
        layers: [dependencies],
        timeout: Duration.minutes(2),
        retryAttempts: 1,
        environment: {
          TABLE_NAME: props.table.tableName,
          STORE_ID: props.storeId,
          // La siembra no llama a pey: esta función no lee ninguna llave ni secreto.
          POWERTOOLS_SERVICE_NAME: "fiado-demo-reset",
          ...storeSettings,
          ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
        },
      });
      props.table.grant(demoResetFn, ...resetActions);
      new scheduler.Schedule(this, "DemoResetSchedule", {
        description: "Fiado: restablecimiento nocturno de la tienda de demostración",
        schedule: scheduler.ScheduleExpression.cron({
          minute: "0",
          hour: String(DEMO_RESET_HOUR),
          timeZone: TimeZone.of(DEMO_RESET_TIMEZONE),
        }),
        target: new LambdaInvoke(demoResetFn, { retryAttempts: 2 }),
      });
    }

    // --- Alarmas ----------------------------------------------------------------
    // Avisan a un tema sin suscriptores: quien opere la instalación se suscribe
    // después del despliegue. Sin datos no hay alarma: una tienda sin
    // movimiento no es una falla.
    const alarmTopic = new sns.Topic(this, "AlarmTopic", {
      displayName: "Fiado: alarmas",
      enforceSSL: true,
    });
    const ownMetric = (metricName: string, service: string, statistic: string) =>
      new cloudwatch.Metric({
        namespace: METRICS_NAMESPACE,
        metricName,
        dimensionsMap: { service },
        statistic,
        period: Duration.minutes(PAYDAY_RATE_MINUTES),
      });
    const alarms: ReadonlyArray<readonly [string, string, cloudwatch.IMetric]> = [
      [
        "WebhookErrorsAlarm",
        "Fiado: la Lambda del webhook falló. pey reintenta; revisa sus registros.",
        webhookFn.metricErrors({ period: Duration.minutes(5), statistic: "Sum" }),
      ],
      [
        "WebhookServerErrorAlarm",
        "Fiado: el webhook respondió 5xx (secreto sin cargar o mal configurado).",
        ownMetric("WebhookServerError", "fiado-webhook", "Sum"),
      ],
      [
        "PaydayErrorsAlarm",
        "Fiado: el proceso del día de pago falló.",
        paydayFn.metricErrors({
          period: Duration.minutes(PAYDAY_RATE_MINUTES),
          statistic: "Sum",
        }),
      ],
      [
        "PaydayFailuresAlarm",
        "Fiado: hay ejecuciones del día de pago en la cola de fallos.",
        paydayFailures.metricApproximateNumberOfMessagesVisible({
          period: Duration.minutes(5),
          statistic: "Maximum",
        }),
      ],
      [
        "StaleExceptionsAlarm",
        "Fiado: hay pagos en «Por revisar» sin resolver desde hace más de un día.",
        ownMetric("ExceptionsOpenOverOneDay", "fiado-payday", "Maximum"),
      ],
    ];
    for (const [id, description, metric] of alarms) {
      const alarm = new cloudwatch.Alarm(this, id, {
        alarmDescription: description,
        metric,
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction(new SnsAction(alarmTopic));
    }

    // Temporal: crea un QR real y concilia pagos para la primera prueba real
    // con pey. Se retira cuando esa prueba termine; la aplicación usa
    // POST /api/charges y POST /api/charges/{id}/verify.
    const peyOpsFn = new lambda.Function(this, "PeyOpsFunction", {
      ...common,
      logGroup: weekLogGroup(this, "PeyOpsLogs"),
      handler: "fiado.entrypoints.pey_ops.handler",
      layers: [dependencies],
      timeout: Duration.seconds(30),
      environment: {
        TABLE_NAME: props.table.tableName,
        PEY_API_KEY_SECRET_ID: peyApiKey,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-pey-ops",
        ...demoMode,
      },
    });
    grantSecrets(peyOpsFn, peyApiKey, peyBankAccountId);
    props.table.grant(
      peyOpsFn,
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:GetItem",
      "dynamodb:Query",
    );

    // --- HTTP API ----------------------------------------------------------------
    // El sitio vive en otro dominio (CloudFront) y usa tokens Bearer, sin cookies.
    if (!props.webUrl) {
      Annotations.of(this).addWarning(
        "Sin el contexto webUrl, CORS acepta cualquier origen. " +
          "El despliegue real debe pasar -c webUrl=https://<sitio>.",
      );
    }
    this.httpApi = new apigwv2.HttpApi(this, "HttpApi", {
      description: "API de Fiado",
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [props.webUrl ?? "*"],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.PUT,
          apigwv2.CorsHttpMethod.DELETE,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ["authorization", "content-type", "idempotency-key"],
        maxAge: Duration.hours(1),
      },
    });
    // Límite de frecuencia para toda la API, incluida la ruta pública del webhook.
    const stage = new apigwv2.HttpStage(this, "DefaultStage", {
      httpApi: this.httpApi,
      stageName: "$default",
      autoDeploy: true,
      throttle: { rateLimit: 20, burstLimit: 40 },
    });

    const authorizer = new HttpUserPoolAuthorizer("CognitoAuthorizer", props.userPool, {
      userPoolClients: [props.userPoolClient],
    });
    const healthIntegration = new HttpLambdaIntegration("HealthIntegration", healthFn, {
      scopePermissionToRoute: false,
    });

    // Pública: comprueba que API Gateway y Lambda responden.
    this.httpApi.addRoutes({
      path: "/health",
      methods: [apigwv2.HttpMethod.GET],
      integration: healthIntegration,
    });
    // Con token: comprueba que el autorizador de Cognito está conectado.
    this.httpApi.addRoutes({
      path: "/api/health",
      methods: [apigwv2.HttpMethod.GET],
      integration: healthIntegration,
      authorizer,
    });
    // Un solo permiso de invocación para todas las rutas de la API.
    const apiIntegration = new HttpLambdaIntegration("ApiIntegration", apiFn, {
      scopePermissionToRoute: false,
    });
    const apiRoutes = [
      ...API_ROUTES,
      ...(props.demo ? DEMO_API_ROUTES : []),
      ...(props.selfServiceStores ? STORES_API_ROUTES : []),
    ];
    const publicRoutes = props.demo ? [...PUBLIC_ROUTES, ...DEMO_PUBLIC_ROUTES] : PUBLIC_ROUTES;
    for (const [method, routePath] of apiRoutes) {
      this.httpApi.addRoutes({
        path: routePath,
        methods: [method],
        integration: apiIntegration,
        authorizer,
      });
    }
    // Mi cuenta: sin autorizador de Cognito y con un límite propio por ruta,
    // más bajo que el del resto de la API.
    const publicIntegration = new HttpLambdaIntegration("PublicIntegration", publicFn, {
      scopePermissionToRoute: false,
    });
    const publicRouteSettings: Record<string, unknown> = {};
    for (const [method, routePath] of publicRoutes) {
      const routes = this.httpApi.addRoutes({
        path: routePath,
        methods: [method],
        integration: publicIntegration,
      });
      publicRouteSettings[`${method} ${routePath}`] = {
        ThrottlingRateLimit: PUBLIC_ROUTE_THROTTLE.rateLimit,
        ThrottlingBurstLimit: PUBLIC_ROUTE_THROTTLE.burstLimit,
      };
      // El límite por ruta solo se puede declarar cuando la ruta ya existe.
      for (const route of routes) stage.node.addDependency(route);
    }
    (stage.node.defaultChild as apigwv2.CfnStage).routeSettings = publicRouteSettings;

    // Sin token: la protege la firma de Standard Webhooks.
    this.httpApi.addRoutes({
      path: "/webhooks/pey",
      methods: [apigwv2.HttpMethod.POST],
      integration: new HttpLambdaIntegration("WebhookIntegration", webhookFn),
    });

    this.apiUrl = this.httpApi.apiEndpoint;
    new CfnOutput(this, "ApiUrl", { value: this.apiUrl });
    new CfnOutput(this, "PeyWebhookUrl", {
      value: `${this.apiUrl}/webhooks/pey`,
      description: "URL que se registra en el portal de pey",
    });
    new CfnOutput(this, "SecretParametersPath", {
      value: `/fiado/${props.storeId}/`,
      description: "Ruta de Parameter Store donde se crean a mano los secretos",
    });
    new CfnOutput(this, "PeyOpsFunctionName", { value: peyOpsFn.functionName });
    new CfnOutput(this, "AlarmTopicArn", {
      value: alarmTopic.topicArn,
      description: "Tema de SNS de las alarmas. Nace sin suscriptores.",
    });
    new CfnOutput(this, "PaydayFailuresQueueUrl", {
      value: paydayFailures.queueUrl,
      description: "Cola de fallos del proceso del día de pago",
    });
  }
}
