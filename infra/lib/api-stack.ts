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
}

/**
 * Stack de API: HTTP API, Lambdas en Python y contenedores de secretos.
 *
 * Cada Lambda recibe solo lo que usa: la de webhook lee el secreto del webhook
 * y escribe en la tabla; la de operación lee la llave y la cuenta de pey.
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
      },
    });
    peyWebhookSecret.grantRead(webhookFn);
    props.table.grant(webhookFn, "dynamodb:PutItem");

    // Temporal: crea un QR real y concilia pagos para probar el hito 1.
    // La sustituyen POST /api/charges y la acción "verificar pago" del hito 2.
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
    props.table.grant(peyOpsFn, "dynamodb:PutItem");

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
