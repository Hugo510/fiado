import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Annotations, Match, Template } from "aws-cdk-lib/assertions";
import { DEFAULT_PUBLIC_CONCURRENCY, PUBLIC_ROUTES } from "../lib/api-stack";
import { buildFiadoApp } from "../lib/build-app";
import { contentSecurityPolicy, PERMISSIONS_POLICY } from "../lib/web-stack";

function buildTestApp(context: Record<string, string> = {}) {
  const webAssetPath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-web-"));
  fs.writeFileSync(path.join(webAssetPath, "index.html"), "<!doctype html><title>Fiado</title>");
  fs.mkdirSync(path.join(webAssetPath, "_next", "static"), { recursive: true });
  const servicesSourcePath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-services-"));
  fs.writeFileSync(path.join(servicesSourcePath, "placeholder.py"), "");

  const layerRequirementsPath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-layer-"));
  fs.writeFileSync(path.join(layerRequirementsPath, "requirements.txt"), "");

  // Sin empaquetar: las pruebas no ejecutan pip ni tocan la red.
  const app = new App({
    context: { "aws:cdk:bundling-stacks": [], ...context },
  });
  return buildFiadoApp(app, { webAssetPath, servicesSourcePath, layerRequirementsPath });
}

function synth() {
  const stacks = buildTestApp();
  return {
    stacks,
    data: Template.fromStack(stacks.data),
    auth: Template.fromStack(stacks.auth),
    api: Template.fromStack(stacks.api),
    web: Template.fromStack(stacks.web),
  };
}

const t = synth();

test("Datos: una sola tabla con PK/SK, dos índices, caducidad y cobro por uso", () => {
  t.data.resourceCountIs("AWS::DynamoDB::GlobalTable", 1);
  t.data.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
    BillingMode: "PAY_PER_REQUEST",
    KeySchema: [
      { AttributeName: "PK", KeyType: "HASH" },
      { AttributeName: "SK", KeyType: "RANGE" },
    ],
    TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true },
    GlobalSecondaryIndexes: [
      Match.objectLike({ IndexName: "GSI1" }),
      Match.objectLike({ IndexName: "GSI2" }),
    ],
  });
});

test("Identidad: grupos de dueño y empleado, cliente web sin secreto y sin registro abierto", () => {
  t.auth.resourceCountIs("AWS::Cognito::UserPool", 1);
  t.auth.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
  });
  t.auth.hasResourceProperties("AWS::Cognito::UserPoolGroup", { GroupName: "owner" });
  t.auth.hasResourceProperties("AWS::Cognito::UserPoolGroup", { GroupName: "employee" });
  t.auth.hasResourceProperties("AWS::Cognito::UserPoolClient", { GenerateSecret: false });
});

test("Identidad: los correos de invitación y de recuperación salen en español", () => {
  const pool = Object.values(t.auth.findResources("AWS::Cognito::UserPool"))[0].Properties;

  // Invitación (AdminCreateUser): lleva el usuario y la contraseña temporal.
  const invite = pool.AdminCreateUserConfig.InviteMessageTemplate;
  assert.equal(invite.EmailSubject, "Tu invitación a Fiado");
  assert.match(invite.EmailMessage, /Tu contraseña temporal: \{####\}/);
  assert.match(invite.EmailMessage, /\{username\}/);
  assert.match(invite.EmailMessage, /Entra a Fiado con ese correo/);
  assert.match(invite.SMSMessage, /\{username\}.*\{####\}/);

  // El código de «¿Olvidaste tu contraseña?» usa la plantilla de verificación, con código.
  assert.equal(pool.VerificationMessageTemplate.DefaultEmailOption, "CONFIRM_WITH_CODE");
  assert.equal(pool.VerificationMessageTemplate.EmailSubject, "Tu código de Fiado");
  assert.match(pool.VerificationMessageTemplate.EmailMessage, /Tu código de Fiado es \{####\}/);
  assert.equal(pool.EmailVerificationSubject, "Tu código de Fiado");
  assert.match(pool.EmailVerificationMessage, /contraseña nueva/);

  // Nada del texto por defecto, que sale en inglés.
  const texts = JSON.stringify([invite, pool.VerificationMessageTemplate]);
  assert.doesNotMatch(texts, /Your|password|verification code/i);

  // Con la dirección del sitio, la invitación dice dónde entrar.
  const withSite = Template.fromStack(buildTestApp({ webUrl: "https://fiado.example" }).auth);
  const invited = Object.values(withSite.findResources("AWS::Cognito::UserPool"))[0].Properties
    .AdminCreateUserConfig.InviteMessageTemplate;
  assert.match(invited.EmailMessage, /Entra en https:\/\/fiado\.example con ese correo/);
});

test("API: Lambda en Python, salud pública y ruta /api protegida con JWT", () => {
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Runtime: Match.stringLikeRegexp("^python3\\."),
    Handler: "fiado.entrypoints.health.handler",
  });
  t.api.hasResourceProperties("AWS::ApiGatewayV2::Route", {
    RouteKey: "GET /health",
    AuthorizationType: "NONE",
  });
  t.api.hasResourceProperties("AWS::ApiGatewayV2::Route", {
    RouteKey: "GET /api/health",
    AuthorizationType: "JWT",
  });
});

test("API: el webhook es público, limitado en frecuencia y con capa de dependencias ARM64", () => {
  t.api.hasResourceProperties("AWS::ApiGatewayV2::Route", {
    RouteKey: "POST /webhooks/pey",
    AuthorizationType: "NONE",
  });
  t.api.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
    StageName: "$default",
    DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
  });
  t.api.hasResourceProperties("AWS::Lambda::LayerVersion", {
    CompatibleArchitectures: ["arm64"],
  });
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.webhook.handler",
    Architectures: ["arm64"],
    Layers: Match.anyValue(),
  });
});

test("API: los secretos son parámetros que se crean a mano; ningún stack guarda secretos", () => {
  for (const context of [{}, { demoMode: "true" }] as Array<Record<string, string>>) {
    const stacks = buildTestApp(context);
    for (const stack of [stacks.data, stacks.auth, stacks.api, stacks.web]) {
      const template = Template.fromStack(stack);
      // Secrets Manager cobra por secreto al mes aunque nadie lo lea.
      template.resourceCountIs("AWS::SecretsManager::Secret", 0);
      // CloudFormation no crea parámetros cifrados: uno declarado aquí iría en claro.
      template.resourceCountIs("AWS::SSM::Parameter", 0);
    }
  }
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.webhook.handler",
    Environment: {
      Variables: Match.objectLike({ WEBHOOK_SECRET_ID: "/fiado/main/pey-webhook-secret" }),
    },
  });
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.api.handler",
    Environment: {
      Variables: Match.objectLike({
        PEY_API_KEY_SECRET_ID: "/fiado/main/pey-api-key",
        PEY_BANK_ACCOUNT_SECRET_ID: "/fiado/main/pey-bank-account-id",
        LINK_KEY_SECRET_ID: "/fiado/main/link-signing-key",
      }),
    },
  });
  // La demostración lee los suyos: nunca comparte secretos con la tienda normal.
  Template.fromStack(buildTestApp({ demoMode: "true" }).api).hasResourceProperties(
    "AWS::Lambda::Function",
    {
      Handler: "fiado.entrypoints.api.handler",
      Environment: {
        Variables: Match.objectLike({
          PEY_API_KEY_SECRET_ID: "/fiado/tienda-de-demostracion/pey-api-key",
        }),
      },
    },
  );
});

test("API: /public va en una Lambda aparte, sin Cognito, con límite propio y sin reservar concurrencia", () => {
  for (const [method, routePath] of PUBLIC_ROUTES) {
    t.api.hasResourceProperties("AWS::ApiGatewayV2::Route", {
      RouteKey: `${method} ${routePath}`,
      AuthorizationType: "NONE",
    });
  }
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.public.handler",
    ReservedConcurrentExecutions: Match.absent(),
    Environment: {
      Variables: Match.objectLike({
        LINK_KEY_SECRET_ID: Match.anyValue(),
        // Pagar desde su celular crea cobros en pey.
        PEY_API_KEY_SECRET_ID: Match.anyValue(),
        PEY_BANK_ACCOUNT_SECRET_ID: Match.anyValue(),
        STORE_ID: "main",
      }),
    },
  });
  for (const route of ["POST /public/charges", "POST /public/charges/{id}/cancel"]) {
    assert.ok(PUBLIC_ROUTES.some(([method, path]) => `${method} ${path}` === route), route);
  }
  const [stage] = Object.values(t.api.findResources("AWS::ApiGatewayV2::Stage"));
  assert.deepEqual(
    stage.Properties.RouteSettings,
    Object.fromEntries(
      PUBLIC_ROUTES.map(([method, routePath]) => [
        `${method} ${routePath}`,
        { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 20 },
      ]),
    ),
  );
  // El límite por ruta se declara después de crear las rutas.
  assert.ok(stage.DependsOn.length >= PUBLIC_ROUTES.length);

  const template = t.api.toJSON() as {
    Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
  };
  const policy = JSON.stringify(
    Object.entries(template.Resources)
      .filter(([name, r]) => r.Type === "AWS::IAM::Policy" && name.startsWith("PublicFunction"))
      .map(([, r]) => r.Properties.PolicyDocument),
  );
  assert.match(policy, /link-signing-key/);
  assert.match(policy, /pey-api-key/);
  assert.match(policy, /pey-bank-account-id/);
  // Nunca el secreto del webhook: esta función no recibe avisos de pey.
  assert.doesNotMatch(policy, /pey-webhook-secret/);
  assert.match(policy, /dynamodb:UpdateItem/);
  assert.match(policy, /dynamodb:PutItem/);
  assert.doesNotMatch(policy, /dynamodb:(\*|Scan|DeleteItem|BatchWriteItem)/);
});

test("API: el día de pago corre cada 15 minutos en su Lambda, con cola de fallos", () => {
  t.api.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "rate(15 minutes)",
    State: "ENABLED",
    Target: Match.objectLike({
      DeadLetterConfig: { Arn: Match.anyValue() },
      RetryPolicy: { MaximumEventAgeInSeconds: 900, MaximumRetryAttempts: 2 },
    }),
  });
  t.api.resourceCountIs("AWS::SQS::Queue", 1);
  t.api.hasResourceProperties("AWS::SQS::Queue", {
    MessageRetentionPeriod: 14 * 24 * 60 * 60,
    SqsManagedSseEnabled: true,
  });
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.payday.handler",
    Timeout: 300,
    DeadLetterConfig: { TargetArn: Match.anyValue() },
    Environment: {
      Variables: Match.objectLike({
        PEY_API_KEY_SECRET_ID: Match.anyValue(),
        PEY_BANK_ACCOUNT_SECRET_ID: Match.anyValue(),
        STORE_ID: "main",
      }),
    },
  });
  // Si la función falla, Lambda reintenta una vez y el evento va a la cola.
  t.api.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
    MaximumRetryAttempts: 1,
    MaximumEventAgeInSeconds: 900,
  });
  const [fn] = Object.values(t.api.findResources("AWS::Lambda::Function")).filter(
    (resource) => resource.Properties.Handler === "fiado.entrypoints.payday.handler",
  );
  // El reloj simulado es solo local: nunca llega a la función.
  assert.equal(fn.Properties.Environment.Variables.FIADO_SIMULATED_CLOCK, undefined);
  assert.equal(fn.Properties.Environment.Variables.LINK_KEY_SECRET_ID, undefined);

  const template = t.api.toJSON() as {
    Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
  };
  const policy = JSON.stringify(
    Object.entries(template.Resources)
      .filter(([name, r]) => r.Type === "AWS::IAM::Policy" && name.startsWith("PaydayFunction"))
      .map(([, r]) => r.Properties.PolicyDocument),
  );
  assert.match(policy, /pey-api-key/);
  assert.match(policy, /pey-bank-account-id/);
  assert.doesNotMatch(policy, /pey-webhook-secret|link-signing-key/);
  assert.match(policy, /dynamodb:Query/);
  assert.match(policy, /sqs:SendMessage/);
  assert.doesNotMatch(policy, /dynamodb:(\*|Scan|DeleteItem|BatchWriteItem)/);
  for (const route of ["PUT /public/payday"]) {
    assert.ok(PUBLIC_ROUTES.some(([method, path]) => `${method} ${path}` === route), route);
  }
});

test("API: las alarmas avisan a un tema de SNS sin suscriptores", () => {
  t.api.resourceCountIs("AWS::SNS::Topic", 1);
  t.api.resourceCountIs("AWS::SNS::Subscription", 0);
  const alarms = Object.values(t.api.findResources("AWS::CloudWatch::Alarm"));
  assert.equal(alarms.length, 5);
  for (const alarm of alarms) {
    assert.equal(alarm.Properties.AlarmActions.length, 1);
    assert.equal(alarm.Properties.TreatMissingData, "notBreaching");
    assert.equal(alarm.Properties.Threshold, 1);
  }
  // Las métricas propias llevan el mismo espacio y servicio que emiten las Lambdas.
  for (const [MetricName, service] of [
    ["WebhookServerError", "fiado-webhook"],
    ["ExceptionsOpenOverOneDay", "fiado-payday"],
  ]) {
    t.api.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "Fiado",
      MetricName,
      Dimensions: [{ Name: "service", Value: service }],
    });
  }
  t.api.hasResourceProperties("AWS::CloudWatch::Alarm", {
    Namespace: "AWS/SQS",
    MetricName: "ApproximateNumberOfMessagesVisible",
  });
  assert.equal(
    alarms.filter(
      (alarm) =>
        alarm.Properties.Namespace === "AWS/Lambda" && alarm.Properties.MetricName === "Errors",
    ).length,
    2,
  );
  for (const [Handler, service] of [
    ["fiado.entrypoints.webhook.handler", "fiado-webhook"],
    ["fiado.entrypoints.payday.handler", "fiado-payday"],
  ]) {
    t.api.hasResourceProperties("AWS::Lambda::Function", {
      Handler,
      Environment: { Variables: Match.objectLike({ POWERTOOLS_SERVICE_NAME: service }) },
    });
  }
});

test("API: la zona horaria y el abono mínimo llegan como configuración", () => {
  const configured = Template.fromStack(
    buildTestApp({ storeTimezone: "America/Tijuana", minPartialCents: "2000" }).api,
  );
  for (const name of ["api", "public", "payday"]) {
    configured.hasResourceProperties("AWS::Lambda::Function", {
      Handler: `fiado.entrypoints.${name}.handler`,
      Environment: {
        Variables: Match.objectLike({
          STORE_TIMEZONE: "America/Tijuana",
          MIN_PARTIAL_CENTS: "2000",
        }),
      },
    });
  }
  const [fn] = Object.values(t.api.findResources("AWS::Lambda::Function")).filter(
    (resource) => resource.Properties.Handler === "fiado.entrypoints.api.handler",
  );
  // Sin configurarlos, valen los de la especificación, que están en el código.
  assert.equal(fn.Properties.Environment.Variables.STORE_TIMEZONE, undefined);
  assert.equal(fn.Properties.Environment.Variables.MIN_PARTIAL_CENTS, undefined);
  assert.throws(() => buildTestApp({ minPartialCents: "5" }), /minPartialCents/);
});

test("API: CORS acepta PUT y DELETE, y solo el origen del sitio cuando se conoce", () => {
  t.api.hasResourceProperties("AWS::ApiGatewayV2::Api", {
    CorsConfiguration: Match.objectLike({
      AllowOrigins: ["*"],
      AllowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    }),
  });
  const open = Annotations.fromStack(t.stacks.api).findWarning("*", Match.stringLikeRegexp("webUrl"));
  assert.equal(open.length, 1, "sin webUrl, synth pasa con una advertencia visible");

  const withSite = buildTestApp({ webUrl: "https://fiado.example", publicConcurrency: "0" });
  const reserved = Template.fromStack(buildTestApp({ publicConcurrency: "5" }).api);
  reserved.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.public.handler",
    ReservedConcurrentExecutions: 5,
  });
  const api = Template.fromStack(withSite.api);
  api.hasResourceProperties("AWS::ApiGatewayV2::Api", {
    CorsConfiguration: Match.objectLike({ AllowOrigins: ["https://fiado.example"] }),
  });
  assert.equal(
    Annotations.fromStack(withSite.api).findWarning("*", Match.stringLikeRegexp("webUrl")).length,
    0,
  );
  // publicConcurrency=0 tampoco reserva: igual que no dar el contexto.
  const [fn] = Object.values(api.findResources("AWS::Lambda::Function")).filter(
    (resource) => resource.Properties.Handler === "fiado.entrypoints.public.handler",
  );
  assert.equal(fn.Properties.ReservedConcurrentExecutions, undefined);
});

test("API: cada Lambda lee solo su secreto y ninguna puede borrar ni recorrer la tabla", () => {
  const template = t.api.toJSON() as {
    Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
  };
  const policyOf = (role: string) =>
    JSON.stringify(
      Object.entries(template.Resources)
        .filter(([name, r]) => r.Type === "AWS::IAM::Policy" && name.startsWith(role))
        .map(([, r]) => r.Properties.PolicyDocument),
    );

  const webhook = policyOf("WebhookFunctionServiceRole");
  assert.match(webhook, /pey-webhook-secret/);
  assert.doesNotMatch(webhook, /pey-api-key|pey-bank-account-id/);
  // Solo lee parámetros con nombre: nunca recorre la ruta ni escribe en ella.
  assert.doesNotMatch(webhook, /ssm:(\*|GetParametersByPath|PutParameter)|secretsmanager/);
  // Descifra solo a través de Parameter Store.
  assert.match(webhook, /kms:ViaService/);
  assert.match(webhook, /dynamodb:PutItem/);
  // Un pago tardío lee por lotes las notas abiertas del cliente.
  assert.match(webhook, /dynamodb:BatchGetItem/);
  assert.doesNotMatch(webhook, /dynamodb:(\*|Scan|DeleteItem|BatchWriteItem)/);

  assert.doesNotMatch(webhook, /link-signing-key/);
  // La de API crea cobros con la llave de pey y nunca ve el secreto del webhook.
  const api = policyOf("ApiFunctionServiceRole");
  assert.match(api, /pey-api-key/);
  assert.match(api, /pey-bank-account-id/);
  assert.doesNotMatch(api, /pey-webhook-secret/);
  // Lee por lotes las notas y los cobros pendientes que señala el índice 1.
  assert.match(api, /dynamodb:BatchGetItem/);
  assert.doesNotMatch(api, /dynamodb:(\*|Scan|DeleteItem|BatchWriteItem)/);
  // El índice 2 localiza el cobro de un pago: ambas deben poder consultarlo.
  assert.match(webhook, /index\/\*/);
  assert.match(api, /index\/\*/);

  const ops = policyOf("PeyOpsFunctionServiceRole");
  assert.match(ops, /pey-api-key/);
  assert.match(ops, /pey-bank-account-id/);
  assert.doesNotMatch(ops, /pey-webhook-secret/);

  assert.equal(policyOf("HealthFunctionServiceRole"), "[]");
});

test("API: el formato del secreto del webhook es configuración explícita", () => {
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.webhook.handler",
    Environment: {
      Variables: Match.objectLike({ PEY_WEBHOOK_SECRET_FORMAT: "base64" }),
    },
  });
});

test("API: el negocio llega como configuración y la cuenta de pey como secreto", () => {
  const template = JSON.stringify(t.api.toJSON());
  assert.doesNotMatch(template, /PEY_BANK_ACCOUNT_ID"/, "el bankAccountId no va en claro");
  t.api.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.pey_ops.handler",
    Environment: {
      Variables: Match.objectLike({
        STORE_ID: "main",
        PEY_BANK_ACCOUNT_SECRET_ID: Match.anyValue(),
        PEY_API_KEY_SECRET_ID: Match.anyValue(),
      }),
    },
  });
});

test("Web: bucket privado detrás de CloudFront con HTTPS obligatorio", () => {
  t.web.hasResourceProperties("AWS::S3::Bucket", {
    PublicAccessBlockConfiguration: {
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    },
  });
  t.web.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: Match.objectLike({
      DefaultRootObject: "index.html",
      DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: "redirect-to-https" }),
    }),
  });
  t.web.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
});

test("Dependencias: API depende de Datos e Identidad; Web, de API e Identidad", () => {
  const names = (stack: { dependencies: { stackName: string }[] }) =>
    stack.dependencies.map((dependency) => dependency.stackName).sort();

  assert.deepEqual(names(t.stacks.data), []);
  assert.deepEqual(names(t.stacks.auth), []);
  assert.deepEqual(names(t.stacks.api), ["FiadoAuth", "FiadoData"]);
  assert.deepEqual(names(t.stacks.web), ["FiadoApi", "FiadoAuth"]);
});

// --- Paridad con el entorno local ------------------------------------------------
// El entorno local describe la tabla y las rutas en services/local/*.json. Estas
// pruebas fallan si CDK y local dejan de coincidir.

const LOCAL = path.resolve(__dirname, "..", "..", "services", "local");
const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(LOCAL, name), "utf8"));

test("Local: la tabla de DynamoDB Local tiene las llaves, índices y TTL de CDK", () => {
  const schema = readJson("table.json");
  const keySchema = (partitionKey: string, sortKey?: string) => [
    { AttributeName: partitionKey, KeyType: "HASH" },
    ...(sortKey ? [{ AttributeName: sortKey, KeyType: "RANGE" }] : []),
  ];
  const [table] = Object.values(t.data.findResources("AWS::DynamoDB::GlobalTable"));
  const properties = table.Properties;

  assert.deepEqual(properties.KeySchema, keySchema(schema.partitionKey, schema.sortKey));
  assert.equal(properties.TimeToLiveSpecification.AttributeName, schema.timeToLiveAttribute);
  assert.deepEqual(
    properties.GlobalSecondaryIndexes.map(
      (index: { IndexName: string; KeySchema: unknown; Projection: unknown }) => ({
        indexName: index.IndexName,
        keySchema: index.KeySchema,
        projection: index.Projection,
      }),
    ),
    schema.globalSecondaryIndexes.map(
      (index: { indexName: string; partitionKey: string; sortKey?: string }) => ({
        indexName: index.indexName,
        keySchema: keySchema(index.partitionKey, index.sortKey),
        projection: { ProjectionType: "ALL" },
      }),
    ),
  );
});

test("Local: el servidor de desarrollo expone las mismas rutas, handlers y protección que CDK", () => {
  const template = t.api.toJSON() as {
    Resources: Record<string, { Type: string; Properties: Record<string, any> }>;
  };
  const resources = template.Resources;
  const handlerOf = (route: { Properties: Record<string, any> }) => {
    const integrationId = route.Properties.Target["Fn::Join"][1][1].Ref as string;
    const functionId = resources[integrationId].Properties.IntegrationUri["Fn::GetAtt"][0];
    return resources[functionId].Properties.Handler as string;
  };
  const deployed = Object.fromEntries(
    Object.values(resources)
      .filter((resource) => resource.Type === "AWS::ApiGatewayV2::Route")
      .map((route) => [
        route.Properties.RouteKey,
        { handler: handlerOf(route), auth: route.Properties.AuthorizationType === "JWT" },
      ]),
  );

  assert.deepEqual(deployed, readJson("routes.json"));
});

/** Los interruptores del config.json que CDK escribe junto al sitio. */
function siteConfig(context: Record<string, string> = {}): Record<string, unknown> {
  const { web } = buildTestApp(context);
  const directory = App.of(web)!.synth().directory;
  const files = fs
    .readdirSync(directory)
    .map((name) => path.join(directory, name, "config.json"))
    .filter((file) => fs.existsSync(file));
  assert.equal(files.length, 1, "un solo config.json");
  const { publicLanding, selfServiceStores } = JSON.parse(fs.readFileSync(files[0], "utf8"));
  return { publicLanding, selfServiceStores };
}

test("Web: la página de inicio va encendida y el alta de tiendas apagada por omisión", () => {
  assert.deepEqual(siteConfig(), { publicLanding: true, selfServiceStores: false });
});

test("Web: los interruptores se cambian con contexto de CDK, sin tocar código", () => {
  assert.deepEqual(siteConfig({ publicLanding: "false" }), {
    publicLanding: false,
    selfServiceStores: false,
  });
  assert.deepEqual(siteConfig({ selfServiceStores: "true" }), {
    publicLanding: true,
    selfServiceStores: true,
  });
  assert.throws(() => buildTestApp({ publicLanding: "quizá" }), /publicLanding/);
});

test("Web: el config.json local de desarrollo no se sube al bucket", () => {
  const webOut = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-web-config-"));
  fs.writeFileSync(path.join(webOut, "index.html"), "<!doctype html>");
  fs.writeFileSync(path.join(webOut, "config.json"), '{"apiUrl":"http://localhost:8787"}');
  fs.mkdirSync(path.join(webOut, "_next", "static"), { recursive: true });
  const app = new App({ outdir: fs.mkdtempSync(path.join(os.tmpdir(), "fiado-cdk-")) });
  app.node.setContext("aws:cdk:bundling-stacks", []);
  const layer = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-layer-"));
  fs.writeFileSync(path.join(layer, "requirements.txt"), "");
  buildFiadoApp(app, {
    webAssetPath: webOut,
    servicesSourcePath: layer,
    layerRequirementsPath: layer,
  });

  const assembly = app.synth();
  const staged = fs
    .readdirSync(assembly.directory)
    .filter((name) => name.startsWith("asset."))
    .map((name) => path.join(assembly.directory, name))
    .filter((dir) => fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, "index.html")));

  assert.equal(staged.length, 1);
  assert.equal(fs.existsSync(path.join(staged[0], "config.json")), false);
});

// --- Tienda de demostración -----------------------------------------------------

type Resources = Record<string, { Type: string; Properties: Record<string, any> }>;

function apiResources(context: Record<string, string> = {}): Resources {
  return (Template.fromStack(buildTestApp(context).api).toJSON() as { Resources: Resources })
    .Resources;
}

function routesOf(resources: Resources): Record<string, { handler: string; auth: boolean }> {
  const handlerOf = (route: { Properties: Record<string, any> }) => {
    const integrationId = route.Properties.Target["Fn::Join"][1][1].Ref as string;
    const functionId = resources[integrationId].Properties.IntegrationUri["Fn::GetAtt"][0];
    return resources[functionId].Properties.Handler as string;
  };
  return Object.fromEntries(
    Object.values(resources)
      .filter((resource) => resource.Type === "AWS::ApiGatewayV2::Route")
      .map((route) => [
        route.Properties.RouteKey,
        { handler: handlerOf(route), auth: route.Properties.AuthorizationType === "JWT" },
      ]),
  );
}

function functions(resources: Resources) {
  return Object.values(resources).filter((resource) => resource.Type === "AWS::Lambda::Function");
}

test("Demostración apagada: la plantilla normal no tiene nada de la demostración", () => {
  const resources = apiResources();
  const text = JSON.stringify(resources);

  for (const forbidden of ["DEMO_MODE", "DEMO_PUSH_ALLOWLIST", "DEMO_DAILY_CHARGE_LIMIT"]) {
    assert.ok(!text.includes(forbidden), `la plantilla normal trae ${forbidden}`);
  }
  assert.ok(!text.includes("demo_reset"), "existe la función de restablecer");
  assert.ok(!text.includes("simulate"), "existe una ruta de pago simulado");
  assert.ok(!text.includes("/api/demo"), "existe una ruta de demostración");
  // Ninguna función puede borrar de la tabla.
  assert.ok(!text.includes("dynamodb:DeleteItem") && !text.includes("dynamodb:BatchWriteItem"));
  assert.equal(
    Object.values(resources).filter((r) => r.Type === "AWS::Scheduler::Schedule").length,
    1,
  );
  // demoMode=false es lo mismo que no decir nada.
  assert.deepEqual(apiResources({ demoMode: "false" }), resources);
});

test("Demostración: DEMO_MODE, negocio fijo, rutas propias y restablecimiento nocturno", () => {
  const stacks = buildTestApp({ demoMode: "true", storeId: "otro-negocio", storeName: "Otro" });
  const resources = (Template.fromStack(stacks.api).toJSON() as { Resources: Resources })
    .Resources;

  // Otro despliegue: stacks y tabla propios, nunca encima del negocio real.
  assert.deepEqual(
    [stacks.data, stacks.auth, stacks.api, stacks.web].map((stack) => stack.stackName),
    ["FiadoDemoData", "FiadoDemoAuth", "FiadoDemoApi", "FiadoDemoWeb"],
  );
  // El negocio no se elige, y toda función que toca la tabla lleva DEMO_MODE.
  for (const fn of functions(resources)) {
    const variables = fn.Properties.Environment?.Variables ?? {};
    if (!("TABLE_NAME" in variables)) continue;
    assert.equal(variables.DEMO_MODE, "1", fn.Properties.Handler);
    assert.equal(variables.STORE_ID, "tienda-de-demostracion", fn.Properties.Handler);
    if ("STORE_NAME" in variables) assert.equal(variables.STORE_NAME, "Tienda El Girasol");
  }
  // La lista de celulares nace vacía y el tope es 200.
  const api = functions(resources).find((fn) => fn.Properties.Handler.endsWith("api.handler"));
  assert.equal(api?.Properties.Environment.Variables.DEMO_PUSH_ALLOWLIST, "");
  assert.equal(api?.Properties.Environment.Variables.DEMO_DAILY_CHARGE_LIMIT, "200");

  const normal = readJson("routes.json");
  const demo = readJson("routes.demo.json");
  assert.deepEqual(routesOf(resources), { ...normal, ...demo });
  assert.deepEqual(Object.keys(demo).sort(), [
    "POST /api/charges/{id}/simulate-payment",
    "POST /api/demo/reset",
    "POST /public/charges/{id}/simulate",
  ]);

  const template = Template.fromStack(stacks.api);
  template.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "fiado.entrypoints.demo_reset.handler",
  });
  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(0 3 * * ? *)",
    ScheduleExpressionTimezone: "America/Mexico_City",
  });
  // La función nocturna no lee ningún secreto.
  const reset = functions(resources).find((fn) =>
    fn.Properties.Handler.endsWith("demo_reset.handler"),
  );
  assert.ok(!JSON.stringify(reset?.Properties.Environment.Variables).includes("SECRET"));
});

test("Demostración: la lista de celulares y el tope se pasan al desplegar y se validan", () => {
  const resources = apiResources({
    demoMode: "true",
    demoPushAllowlist: "5555550101, 5555550102",
    demoDailyChargeLimit: "50",
  });
  for (const handler of ["api.handler", "public.handler", "payday.handler"]) {
    const fn = functions(resources).find((each) => each.Properties.Handler.endsWith(handler));
    assert.equal(fn?.Properties.Environment.Variables.DEMO_PUSH_ALLOWLIST, "5555550101,5555550102");
    assert.equal(fn?.Properties.Environment.Variables.DEMO_DAILY_CHARGE_LIMIT, "50");
  }

  assert.throws(() => buildTestApp({ demoMode: "si" }), /demoMode/);
  assert.throws(() => buildTestApp({ demoMode: "true", demoPushAllowlist: "555" }), /10 dígitos/);
  assert.throws(() => buildTestApp({ demoMode: "true", demoDailyChargeLimit: "0" }), /entero/);
  // Sin demoMode, esos contextos no se ignoran en silencio.
  assert.throws(() => buildTestApp({ demoPushAllowlist: "5555550101" }), /demoMode=true/);
  assert.throws(() => buildTestApp({ demoDailyChargeLimit: "10" }), /demoMode=true/);
});

const VARIANTS: ReadonlyArray<Record<string, string>> = [{}, { demoMode: "true" }];

test("Costo: ninguna variante trae red propia, concurrencia aprovisionada ni reservada", () => {
  for (const context of VARIANTS) {
    const stacks = buildTestApp(context);
    for (const stack of [stacks.data, stacks.auth, stacks.api, stacks.web]) {
      const resources = Object.values(
        Template.fromStack(stack).toJSON().Resources as Record<
          string,
          { Type: string; Properties?: Record<string, unknown> }
        >,
      );
      for (const resource of resources) {
        // Sin VPC no hay NAT, direcciones fijas ni puntos de enlace que cobren por hora.
        assert.ok(!resource.Type.startsWith("AWS::EC2::"), `${stack.stackName}: ${resource.Type}`);
        assert.equal(resource.Properties?.VpcConfig, undefined, stack.stackName);
        assert.equal(resource.Properties?.ProvisionedConcurrencyConfig, undefined, stack.stackName);
        assert.equal(resource.Properties?.ReservedConcurrentExecutions, undefined, stack.stackName);
      }
    }
  }
});

test("Costo: la concurrencia reservada vale 0 por defecto y se sube por contexto", () => {
  // Una cuenta nueva puede traer una cuota de 10: reservar haría fallar el primer despliegue.
  assert.equal(DEFAULT_PUBLIC_CONCURRENCY, 0);
  for (const context of VARIANTS) {
    const raised = Template.fromStack(buildTestApp({ ...context, publicConcurrency: "3" }).api);
    raised.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "fiado.entrypoints.public.handler",
      ReservedConcurrentExecutions: 3,
    });
  }
  assert.throws(() => buildTestApp({ publicConcurrency: "-1" }), /publicConcurrency/);
  assert.throws(() => buildTestApp({ publicConcurrency: "1.5" }), /publicConcurrency/);
});

test("Región: todo vive en la región del despliegue, sin Lambda@Edge ni certificados", () => {
  // El plan gratuito no admite Lambda@Edge ni funciones entre regiones.
  for (const context of VARIANTS) {
    const stacks = buildTestApp(context);
    const all = [stacks.data, stacks.auth, stacks.api, stacks.web];
    // Los cuatro stacks comparten entorno: ninguno fija una región propia.
    assert.equal(new Set(all.map((stack) => stack.region)).size, 1);
    assert.equal(new Set(all.map((stack) => stack.account)).size, 1);
    for (const stack of all) {
      const json = Template.fromStack(stack).toJSON();
      const text = JSON.stringify(json);
      // Ninguna región escrita a mano: ni us-east-1 (certificados, Lambda@Edge) ni otra.
      assert.doesNotMatch(text, /\b[a-z]{2}-[a-z]+-\d\b/, stack.stackName);
      // Lambda@Edge aparece como asociación de la distribución o como principal de un rol.
      assert.doesNotMatch(text, /LambdaFunctionAssociations|edgelambda/, stack.stackName);
      const resources = Object.values(
        json.Resources as Record<string, { Type: string; Properties?: Record<string, any> }>,
      );
      for (const resource of resources) {
        // Sin dominio propio no hay certificado; el de CloudFront tendría que vivir en us-east-1.
        assert.ok(
          !resource.Type.startsWith("AWS::CertificateManager::"),
          `${stack.stackName}: ${resource.Type}`,
        );
        // WAF para CloudFront y los parámetros entre regiones crean recursos fuera de la región.
        assert.ok(!resource.Type.startsWith("AWS::WAFv2::"), `${stack.stackName}: ${resource.Type}`);
        assert.ok(
          !resource.Type.startsWith("Custom::CrossRegion"),
          `${stack.stackName}: ${resource.Type}`,
        );
        if (resource.Type === "AWS::CloudFront::Distribution") {
          const config = resource.Properties?.DistributionConfig;
          assert.equal(config.Aliases, undefined, "sin dominio propio");
          assert.equal(config.ViewerCertificate, undefined, "certificado por defecto de CloudFront");
          assert.equal(config.WebACLId, undefined);
        }
        // La tabla tiene una sola réplica: la de la región del stack.
        if (resource.Type === "AWS::DynamoDB::GlobalTable") {
          assert.deepEqual(
            resource.Properties?.Replicas.map((replica: { Region: unknown }) => replica.Region),
            [{ Ref: "AWS::Region" }],
          );
        }
      }
    }
  }
});

test("Web: lo que no existe sale con la página 404 del sitio, sin tocar la reescritura", () => {
  for (const context of VARIANTS) {
    const web = Template.fromStack(buildTestApp(context).web);
    web.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        // S3 privado responde 403 a lo que falta; las dos salen como 404 con la misma página.
        CustomErrorResponses: [403, 404].map((ErrorCode) => ({
          ErrorCode,
          ResponseCode: 404,
          ResponsePagePath: "/404.html",
        })),
        DefaultCacheBehavior: Match.objectLike({
          FunctionAssociations: [
            Match.objectLike({ EventType: "viewer-request", FunctionARN: Match.anyValue() }),
          ],
        }),
      }),
    });
    // La reescritura sigue siendo la única función, y deja en paz los archivos con extensión.
    web.resourceCountIs("AWS::CloudFront::Function", 1);
    const [fn] = Object.values(web.findResources("AWS::CloudFront::Function"));
    const handler = new Function(`${fn.Properties.FunctionCode}; return handler;`)() as (event: {
      request: { uri: string };
    }) => { uri: string };
    const rewrite = (uri: string) => handler({ request: { uri } }).uri;
    assert.equal(rewrite("/"), "/index.html");
    assert.equal(rewrite("/cliente/"), "/cliente/index.html");
    assert.equal(rewrite("/cliente"), "/cliente/index.html");
    assert.equal(rewrite("/no-existe"), "/no-existe/index.html");
    assert.equal(rewrite("/404.html"), "/404.html");
    assert.equal(rewrite("/sw.js"), "/sw.js");
    assert.equal(rewrite("/manifest.webmanifest"), "/manifest.webmanifest");
    assert.equal(rewrite("/_next/static/chunks/a.b.js"), "/_next/static/chunks/a.b.js");
  }
});

test("Web: los archivos con hash se guardan un año y lo demás siempre pregunta si cambió", () => {
  for (const context of VARIANTS) {
    const web = Template.fromStack(buildTestApp(context).web);
    web.resourceCountIs("Custom::CDKBucketDeployment", 2);
    // /_next/static/: inmutable, en su propia carpeta y sin invalidar la distribución.
    web.hasResourceProperties("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: "_next/static",
      SystemMetadata: { "cache-control": "public, max-age=31536000, immutable" },
      Prune: true,
      DistributionId: Match.absent(),
    });
    // Lo demás: no-cache, invalida todo y al limpiar no borra los archivos con hash.
    web.hasResourceProperties("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: Match.absent(),
      SystemMetadata: { "cache-control": "no-cache" },
      Prune: true,
      Exclude: ["_next/static/*"],
      DistributionPaths: ["/*"],
    });
    // Los archivos con hash suben antes que las páginas que los usan.
    const deployments = web.findResources("Custom::CDKBucketDeployment");
    const [staticId] = Object.entries(deployments).find(
      ([, resource]) => resource.Properties.DestinationBucketKeyPrefix === "_next/static",
    )!;
    const [, site] = Object.entries(deployments).find(
      ([, resource]) => resource.Properties.DestinationBucketKeyPrefix === undefined,
    )!;
    assert.ok([site.DependsOn].flat().includes(staticId));
  }
  assert.throws(() => {
    const webAssetPath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-web-incompleto-"));
    fs.writeFileSync(path.join(webAssetPath, "index.html"), "<!doctype html>");
    buildFiadoApp(new App(), { webAssetPath });
  }, /incompleto/);
});

test("Web: cada archivo del sitio se sube una sola vez, en la parte que le toca", () => {
  const webOut = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-web-partes-"));
  const write = (name: string) => {
    const file = path.join(webOut, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, name);
  };
  for (const name of [
    "index.html",
    "404.html",
    "sw.js",
    "cliente/index.html",
    "_next/static/chunks/a1b2.js",
    "_next/static/media/logo.c3d4.svg",
  ]) {
    write(name);
  }
  const app = new App({ outdir: fs.mkdtempSync(path.join(os.tmpdir(), "fiado-cdk-")) });
  app.node.setContext("aws:cdk:bundling-stacks", []);
  const layer = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-layer-"));
  fs.writeFileSync(path.join(layer, "requirements.txt"), "");
  buildFiadoApp(app, { webAssetPath: webOut, servicesSourcePath: layer, layerRequirementsPath: layer });

  const assembly = app.synth();
  const staged = fs
    .readdirSync(assembly.directory)
    .filter((name) => name.startsWith("asset."))
    .map((name) => path.join(assembly.directory, name))
    .filter((dir) => fs.statSync(dir).isDirectory());
  const has = (dir: string, name: string) => fs.existsSync(path.join(dir, ...name.split("/")));

  const site = staged.filter((dir) => has(dir, "index.html"));
  assert.equal(site.length, 1);
  for (const name of ["404.html", "sw.js", "cliente/index.html"]) assert.ok(has(site[0], name), name);
  assert.equal(has(site[0], "_next/static/chunks/a1b2.js"), false);
  assert.equal(has(site[0], "_next/static/media/logo.c3d4.svg"), false);

  // La otra parte es la carpeta _next/static tal cual: va al bucket bajo ese prefijo.
  const hashed = staged.filter((dir) => has(dir, "chunks/a1b2.js"));
  assert.equal(hashed.length, 1);
  assert.ok(has(hashed[0], "media/logo.c3d4.svg"));
  assert.equal(has(hashed[0], "index.html"), false);
});

/** Arma el texto de una cabecera sustituyendo las referencias de CloudFormation por marcas. */
function flatten(value: unknown): string {
  if (typeof value === "string") return value;
  const node = value as Record<string, any>;
  if (node["Fn::Join"]) return node["Fn::Join"][1].map(flatten).join(node["Fn::Join"][0]);
  if (node["Fn::ImportValue"]) return "<api>";
  if (node.Ref) return `<${node.Ref}>`;
  throw new Error(`Referencia inesperada: ${JSON.stringify(value)}`);
}

function headersPolicy(context: Record<string, string> = {}) {
  const web = Template.fromStack(buildTestApp(context).web);
  web.resourceCountIs("AWS::CloudFront::ResponseHeadersPolicy", 1);
  const [[logicalId, policy]] = Object.entries(
    web.findResources("AWS::CloudFront::ResponseHeadersPolicy"),
  );
  // La distribución usa esa política en su único comportamiento.
  web.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: Match.objectLike({
      DefaultCacheBehavior: Match.objectLike({ ResponseHeadersPolicyId: { Ref: logicalId } }),
      CacheBehaviors: Match.absent(),
    }),
  });
  const config = policy.Properties.ResponseHeadersPolicyConfig;
  const custom = new Map<string, string>(
    (config.CustomHeadersConfig?.Items ?? []).map(
      (item: { Header: string; Value: unknown; Override: boolean }) => {
        assert.equal(item.Override, true, item.Header);
        return [item.Header, flatten(item.Value)];
      },
    ),
  );
  return { security: config.SecurityHeadersConfig, custom };
}

const EXPECTED_CSP = contentSecurityPolicy(
  "<api>",
  "https://cognito-idp.<AWS::Region>.<AWS::URLSuffix>",
);

test("Web: cabeceras de seguridad en todas las respuestas del sitio", () => {
  for (const context of VARIANTS) {
    const { security, custom } = headersPolicy(context);
    assert.deepEqual(security.StrictTransportSecurity, {
      AccessControlMaxAgeSec: 31_536_000,
      IncludeSubdomains: true,
      Override: true,
    });
    assert.deepEqual(security.ContentTypeOptions, { Override: true });
    assert.deepEqual(security.FrameOptions, { FrameOption: "DENY", Override: true });
    assert.deepEqual(security.ReferrerPolicy, {
      ReferrerPolicy: "strict-origin-when-cross-origin",
      Override: true,
    });
    assert.equal(custom.get("Permissions-Policy"), PERMISSIONS_POLICY);
    assert.match(PERMISSIONS_POLICY, /camera=\(\)/);
  }
});

test("Web: la política de contenido solo deja hablar con la API y con Cognito de la instalación", () => {
  // Ninguna dirección escrita a mano: salen de los stacks de API e Identidad.
  assert.equal(
    EXPECTED_CSP,
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; font-src 'self'; " +
      "connect-src 'self' <api> https://cognito-idp.<AWS::Region>.<AWS::URLSuffix>; " +
      "manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; " +
      "form-action 'self'; frame-ancestors 'none'",
  );
  assert.doesNotMatch(EXPECTED_CSP, /\*|unsafe-eval|https?:(?!\/\/cognito-idp)/);

  for (const variant of VARIANTS) {
    // Por defecto la política solo informa: no bloquea nada.
    const byDefault = headersPolicy(variant);
    assert.equal(byDefault.security.ContentSecurityPolicy, undefined);
    assert.equal(byDefault.custom.get("Content-Security-Policy-Report-Only"), EXPECTED_CSP);

    const enforced = headersPolicy({ ...variant, contentSecurityPolicy: "enforce" });
    assert.equal(flatten(enforced.security.ContentSecurityPolicy.ContentSecurityPolicy), EXPECTED_CSP);
    assert.equal(enforced.security.ContentSecurityPolicy.Override, true);
    assert.equal(enforced.custom.has("Content-Security-Policy-Report-Only"), false);

    const off = headersPolicy({ ...variant, contentSecurityPolicy: "off" });
    assert.equal(off.security.ContentSecurityPolicy, undefined);
    assert.equal(off.custom.has("Content-Security-Policy-Report-Only"), false);
    // Las demás cabeceras no dependen de la política de contenido.
    assert.equal(off.custom.get("Permissions-Policy"), PERMISSIONS_POLICY);
  }
  assert.throws(() => buildTestApp({ contentSecurityPolicy: "si" }), /contentSecurityPolicy/);
});

test("Costo: cada función tiene su grupo de registros, con 7 días y borrado con el stack", () => {
  for (const context of VARIANTS) {
    const stacks = buildTestApp(context);
    for (const stack of [stacks.api, stacks.web]) {
      const template = Template.fromStack(stack);
      const functions = Object.values(template.findResources("AWS::Lambda::Function"));
      const groups = template.findResources("AWS::Logs::LogGroup");
      assert.ok(functions.length > 0, stack.stackName);
      // Una función sin grupo declarado crea el suyo al ejecutarse, sin caducidad.
      for (const fn of functions) {
        const group = fn.Properties.LoggingConfig?.LogGroup?.Ref as string | undefined;
        assert.ok(group && groups[group], `${stack.stackName}: ${fn.Properties.Handler}`);
      }
      for (const [name, group] of Object.entries(groups)) {
        assert.equal(group.Properties.RetentionInDays, 7, name);
        assert.equal(group.DeletionPolicy, "Delete", name);
      }
    }
  }
});

test("Alta de tiendas apagada: sin registro abierto, sin su ruta, sin su función ni su variable", () => {
  const resources = apiResources();
  const text = JSON.stringify(resources);

  for (const forbidden of ["SELF_SERVICE_STORES", "bank_accounts", "/api/stores"]) {
    assert.ok(!text.includes(forbidden), `la plantilla normal trae ${forbidden}`);
  }
  t.auth.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
  });
  // Decirlo apagado es lo mismo que no decirlo.
  const off = buildTestApp({ selfServiceStores: "false" });
  assert.deepEqual(Template.fromStack(off.auth).toJSON(), t.auth.toJSON());
});

test("Alta de tiendas encendida: registro con correo verificado, ruta del alta y programador de cuentas", () => {
  const stacks = buildTestApp({ selfServiceStores: "true" });
  const auth = Template.fromStack(stacks.auth);
  const api = Template.fromStack(stacks.api);
  const resources = (api.toJSON() as { Resources: Resources }).Resources;

  auth.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: false },
    AutoVerifiedAttributes: ["email"],
  });
  // Quien se registra no cae en ningún grupo: los grupos siguen siendo dos.
  auth.resourceCountIs("AWS::Cognito::UserPoolGroup", 2);

  assert.deepEqual(routesOf(resources), {
    ...readJson("routes.json"),
    ...readJson("routes.stores.json"),
  });
  // Toda función que atiende personas, avisos o cobros resuelve el negocio por petición.
  for (const name of ["api", "public", "webhook", "payday", "bank_accounts"]) {
    const fn = functions(resources).find((each) =>
      each.Properties.Handler.endsWith(`${name}.handler`),
    );
    assert.equal(fn?.Properties.Environment.Variables.SELF_SERVICE_STORES, "1", name);
  }
  api.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "rate(30 minutes)",
  });
  // La función de cuentas lee la llave de pey y nada más: ni el webhook ni los enlaces.
  const bank = functions(resources).find((each) =>
    each.Properties.Handler.endsWith("bank_accounts.handler"),
  );
  const variables = Object.keys(bank?.Properties.Environment.Variables ?? {});
  assert.ok(!variables.includes("WEBHOOK_SECRET_ID"));
  assert.ok(!variables.includes("LINK_KEY_SECRET_ID"));
});

test("Alta de tiendas: la demostración no la admite", () => {
  assert.throws(
    () => buildTestApp({ demoMode: "true", selfServiceStores: "true" }),
    /no admite el alta de tiendas/,
  );
});
