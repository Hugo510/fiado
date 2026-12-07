import { CfnOutput, Duration, SecretValue, Stack, type StackProps } from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";
import { PYTHON_ARCHITECTURE, PYTHON_RUNTIME, pythonDependenciesLayer } from "./python-layer";

/** Valor con el que nacen los secretos. El real se carga a mano después del despliegue. */
export const SECRET_PLACEHOLDER = "PENDIENTE";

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
  /** Dirección HTTPS del sitio; a ella vuelve el cliente tras pagar un link. */
  readonly webUrl?: string;
}

/** Rutas de la Lambda de API. Todas exigen token de Cognito. */
export const API_ROUTES: ReadonlyArray<readonly [apigwv2.HttpMethod, string]> = [
  [apigwv2.HttpMethod.GET, "/api/me"],
  [apigwv2.HttpMethod.GET, "/api/customers"],
  [apigwv2.HttpMethod.POST, "/api/customers"],
  [apigwv2.HttpMethod.GET, "/api/customers/{id}/debts"],
  [apigwv2.HttpMethod.POST, "/api/debts"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/cancel"],
  [apigwv2.HttpMethod.POST, "/api/debts/{id}/forgive"],
  [apigwv2.HttpMethod.POST, "/api/charges"],
  [apigwv2.HttpMethod.GET, "/api/charges/{id}"],
  [apigwv2.HttpMethod.POST, "/api/charges/{id}/verify"],
  [apigwv2.HttpMethod.POST, "/api/charges/{id}/cancel"],
  [apigwv2.HttpMethod.GET, "/api/customers/{id}/receipts"],
  [apigwv2.HttpMethod.GET, "/api/receipts"],
  [apigwv2.HttpMethod.GET, "/api/receipts/{id}"],
  [apigwv2.HttpMethod.GET, "/api/summary"],
  [apigwv2.HttpMethod.GET, "/api/exceptions"],
  [apigwv2.HttpMethod.POST, "/api/exceptions/{id}/resolve"],
  [apigwv2.HttpMethod.GET, "/api/events"],
];

/**
 * Stack de API: HTTP API, Lambdas en Python y contenedores de secretos.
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

    // --- Secretos: CDK crea el contenedor, nunca el valor real. ---------------
    const placeholder = SecretValue.unsafePlainText(SECRET_PLACEHOLDER);
    const peyApiKey = new secretsmanager.Secret(this, "PeyApiKey", {
      description: "Fiado: llave de la API de pey. Se carga a mano.",
      secretStringValue: placeholder,
    });
    const peyWebhookSecret = new secretsmanager.Secret(this, "PeyWebhookSecret", {
      description: "Fiado: secreto del webhook de pey. Se carga a mano tras registrar la URL.",
      secretStringValue: placeholder,
    });

    const peyBankAccountId = new secretsmanager.Secret(this, "PeyBankAccountId", {
      description: "Fiado: bankAccountId de pey que recibe los cobros. Se carga a mano.",
      secretStringValue: placeholder,
    });

    // --- Lambdas ---------------------------------------------------------------
    const code = lambda.Code.fromAsset(props.servicesSourcePath, {
      exclude: ["**/__pycache__", "**/*.pyc", "*.egg-info"],
    });
    const dependencies = pythonDependenciesLayer(
      this,
      "PythonDependencies",
      props.layerRequirementsPath,
    );
    const common = {
      runtime: PYTHON_RUNTIME,
      architecture: PYTHON_ARCHITECTURE,
      code,
      memorySize: 512,
    } satisfies Partial<lambda.FunctionProps>;

    const healthFn = new lambda.Function(this, "HealthFunction", {
      ...common,
      handler: "fiado.entrypoints.health.handler",
      memorySize: 256,
      timeout: Duration.seconds(5),
    });

    const webhookFn = new lambda.Function(this, "WebhookFunction", {
      ...common,
      handler: "fiado.entrypoints.webhook.handler",
      layers: [dependencies],
      timeout: Duration.seconds(10),
      environment: {
        TABLE_NAME: props.table.tableName,
        WEBHOOK_SECRET_ID: peyWebhookSecret.secretArn,
        // Cómo leer un secreto sin prefijo whsec_: "base64" (estándar) o "text".
        PEY_WEBHOOK_SECRET_FORMAT: props.webhookSecretFormat,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-webhook",
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
      },
    });
    peyWebhookSecret.grantRead(webhookFn);
    // Localiza el cobro (lectura e índice 2) y lo salda en una transacción.
    // Un pago tardío se reparte entre las notas abiertas del cliente, que se
    // leen por el índice 1 y después, en consistente, por lotes.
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
      handler: "fiado.entrypoints.api.handler",
      layers: [dependencies],
      timeout: Duration.seconds(29),
      environment: {
        TABLE_NAME: props.table.tableName,
        PEY_API_KEY_SECRET_ID: peyApiKey.secretArn,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId.secretArn,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-api",
        ...(props.storeName ? { STORE_NAME: props.storeName } : {}),
        ...(props.peyApiKeyId ? { PEY_API_KEY_ID: props.peyApiKeyId } : {}),
        ...(props.webUrl ? { WEB_URL: props.webUrl } : {}),
      },
    });
    peyApiKey.grantRead(apiFn);
    peyBankAccountId.grantRead(apiFn);
    props.table.grant(
      apiFn,
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:GetItem",
      // Lectura consistente, por lotes, de las notas y cobros que señala el índice 1.
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
    );

    // Temporal: crea un QR real y concilia pagos para la primera prueba real
    // con pey. Se retira cuando esa prueba termine; la aplicación usa
    // POST /api/charges y POST /api/charges/{id}/verify.
    const peyOpsFn = new lambda.Function(this, "PeyOpsFunction", {
      ...common,
      handler: "fiado.entrypoints.pey_ops.handler",
      layers: [dependencies],
      timeout: Duration.seconds(30),
      environment: {
        TABLE_NAME: props.table.tableName,
        PEY_API_KEY_SECRET_ID: peyApiKey.secretArn,
        PEY_BANK_ACCOUNT_SECRET_ID: peyBankAccountId.secretArn,
        STORE_ID: props.storeId,
        POWERTOOLS_SERVICE_NAME: "fiado-pey-ops",
      },
    });
    peyApiKey.grantRead(peyOpsFn);
    peyBankAccountId.grantRead(peyOpsFn);
    props.table.grant(
      peyOpsFn,
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:GetItem",
      "dynamodb:Query",
    );

    // --- HTTP API ----------------------------------------------------------------
    // El sitio vive en otro dominio (CloudFront) y usa tokens Bearer, sin cookies.
    this.httpApi = new apigwv2.HttpApi(this, "HttpApi", {
      description: "API de Fiado",
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: ["*"],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ["authorization", "content-type", "idempotency-key"],
        maxAge: Duration.hours(1),
      },
    });
    // Límite de frecuencia para toda la API, incluida la ruta pública del webhook.
    new apigwv2.HttpStage(this, "DefaultStage", {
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
    for (const [method, routePath] of API_ROUTES) {
      this.httpApi.addRoutes({
        path: routePath,
        methods: [method],
        integration: apiIntegration,
        authorizer,
      });
    }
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
    new CfnOutput(this, "PeyApiKeySecretArn", { value: peyApiKey.secretArn });
    new CfnOutput(this, "PeyWebhookSecretArn", { value: peyWebhookSecret.secretArn });
    new CfnOutput(this, "PeyBankAccountIdSecretArn", { value: peyBankAccountId.secretArn });
    new CfnOutput(this, "PeyOpsFunctionName", { value: peyOpsFn.functionName });
  }
}
