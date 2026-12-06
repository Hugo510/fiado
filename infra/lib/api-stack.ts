import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as lambda from "aws-cdk-lib/aws-lambda";
import type { Construct } from "constructs";

export interface ApiStackProps extends StackProps {
  readonly table: dynamodb.ITableV2;
  readonly userPool: cognito.IUserPool;
  readonly userPoolClient: cognito.IUserPoolClient;
  /** Carpeta con el paquete Python `fiado` (services/src). */
  readonly servicesSourcePath: string;
}

/**
 * Stack de API: HTTP API y Lambdas en Python.
 *
 * En el hito 0 solo existe la función de salud, sin permisos sobre la tabla ni
 * los secretos. Las Lambdas de API y de webhook llegan en los hitos 1 y 2, cada
 * una con los permisos mínimos que use.
 */
export class ApiStack extends Stack {
  public readonly httpApi: apigwv2.HttpApi;
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    const healthFn = new lambda.Function(this, "HealthFunction", {
      runtime: lambda.Runtime.PYTHON_3_13,
      architecture: lambda.Architecture.ARM_64,
      handler: "fiado.entrypoints.health.handler",
      code: lambda.Code.fromAsset(props.servicesSourcePath, {
        exclude: ["**/__pycache__", "**/*.pyc", "*.egg-info"],
      }),
      memorySize: 256,
      timeout: Duration.seconds(5),
      environment: { TABLE_NAME: props.table.tableName },
    });

    // El sitio vive en otro dominio (CloudFront) y usa tokens Bearer, sin cookies.
    this.httpApi = new apigwv2.HttpApi(this, "HttpApi", {
      description: "API de Fiado",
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

    this.apiUrl = this.httpApi.apiEndpoint;
    new CfnOutput(this, "ApiUrl", { value: this.apiUrl });
  }
}
