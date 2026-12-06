#!/usr/bin/env node
import { App, Tags } from "aws-cdk-lib";
import { buildFiadoApp } from "../lib/build-app";

const app = new App();

// La cuenta y la región salen del perfil de AWS activo; nunca se escriben aquí.
buildFiadoApp(app, {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
});

Tags.of(app).add("project", "fiado");
