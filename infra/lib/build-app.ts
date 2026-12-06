import * as path from "node:path";
import { App, type Environment } from "aws-cdk-lib";
import { ApiStack } from "./api-stack";
import { AuthStack } from "./auth-stack";
import { DataStack } from "./data-stack";
import { WebStack } from "./web-stack";

const REPO_ROOT = path.resolve(__dirname, "..", "..");

export interface FiadoAppProps {
  /** Cuenta y región de destino. Sin ellas los stacks son agnósticos del entorno. */
  readonly env?: Environment;
  /** Código Python de las Lambdas. Por defecto, services/src. */
  readonly servicesSourcePath?: string;
  /** Sitio compilado por Next.js. Por defecto, web/out. */
  readonly webAssetPath?: string;
}

export interface FiadoStacks {
  readonly data: DataStack;
  readonly auth: AuthStack;
  readonly api: ApiStack;
  readonly web: WebStack;
}

/** Arma los cuatro stacks y sus dependencias: Datos e Identidad, luego API, luego Web. */
export function buildFiadoApp(app: App, props: FiadoAppProps = {}): FiadoStacks {
  const { env } = props;

  const data = new DataStack(app, "FiadoData", { env });
  const auth = new AuthStack(app, "FiadoAuth", { env });
  const api = new ApiStack(app, "FiadoApi", {
    env,
    table: data.table,
    userPool: auth.userPool,
    userPoolClient: auth.webClient,
    servicesSourcePath: props.servicesSourcePath ?? path.join(REPO_ROOT, "services", "src"),
  });
  const web = new WebStack(app, "FiadoWeb", {
    env,
    apiUrl: api.apiUrl,
    userPool: auth.userPool,
    userPoolClient: auth.webClient,
    webAssetPath: props.webAssetPath ?? path.join(REPO_ROOT, "web", "out"),
  });

  return { data, auth, api, web };
}
