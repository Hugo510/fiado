import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { buildFiadoApp } from "../lib/build-app";

function synth() {
  const webAssetPath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-web-"));
  fs.writeFileSync(path.join(webAssetPath, "index.html"), "<!doctype html><title>Fiado</title>");
  const servicesSourcePath = fs.mkdtempSync(path.join(os.tmpdir(), "fiado-services-"));
  fs.writeFileSync(path.join(servicesSourcePath, "placeholder.py"), "");

  const stacks = buildFiadoApp(new App(), { webAssetPath, servicesSourcePath });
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
