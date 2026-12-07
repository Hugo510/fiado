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
  /** requirements.txt de la capa de Python. Por defecto, services/layer. */
  readonly layerRequirementsPath?: string;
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
    layerRequirementsPath:
      props.layerRequirementsPath ?? path.join(REPO_ROOT, "services", "layer"),
    storeId: contextString(app, "storeId") ?? "main",
    webhookSecretFormat: webhookSecretFormat(app),
    storeName: contextString(app, "storeName"),
    peyApiKeyId: contextString(app, "peyApiKeyId"),
    webUrl: httpsUrl(app, "webUrl"),
    publicConcurrency: publicConcurrency(app),
    storeTimezone: contextString(app, "storeTimezone"),
    minPartialCents: minPartialCents(app),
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

/** Contexto `peyWebhookSecretFormat`: "base64" (por defecto, el estándar) o "text". */
function webhookSecretFormat(app: App): "base64" | "text" {
  const value = contextString(app, "peyWebhookSecretFormat") ?? "base64";
  if (value !== "base64" && value !== "text") {
    throw new Error(`peyWebhookSecretFormat debe ser "base64" o "text", no "${value}"`);
  }
  return value;
}

/** Contexto `publicConcurrency`: concurrencia reservada de la Lambda pública; 0 no reserva. */
function publicConcurrency(app: App): number | undefined {
  const value = contextString(app, "publicConcurrency");
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`publicConcurrency debe ser un entero de 0 en adelante, no "${value}"`);
  }
  return parsed;
}

/** Contexto `minPartialCents`: abono mínimo en centavos, de $1.00 a $1,000.00. */
function minPartialCents(app: App): number | undefined {
  const value = contextString(app, "minPartialCents");
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 100 || parsed > 100_000) {
    throw new Error(`minPartialCents debe ser un entero de 100 a 100000, no "${value}"`);
  }
  return parsed;
}

/** Contexto opcional que debe ser una dirección HTTPS, sin diagonal final. */
function httpsUrl(app: App, key: string): string | undefined {
  const value = contextString(app, key);
  if (value !== undefined && !value.startsWith("https://")) {
    throw new Error(`${key} debe empezar con https://`);
  }
  return value?.replace(/\/+$/, "");
}

/** Lee configuración de `cdk.json` o de `-c clave=valor`. Vacío cuenta como ausente. */
function contextString(app: App, key: string): string | undefined {
  const value: unknown = app.node.tryGetContext(key);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
