import * as path from "node:path";
import { App, type Environment } from "aws-cdk-lib";
import {
  ApiStack,
  DEFAULT_DEMO_DAILY_CHARGE_LIMIT,
  DEMO_STORE_ID,
  DEMO_STORE_NAME,
  type DemoSettings,
} from "./api-stack";
import { AuthStack } from "./auth-stack";
import { DataStack } from "./data-stack";
import { type ContentSecurityPolicyMode, WebStack } from "./web-stack";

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
  const demo = demoSettings(app);
  const selfServiceStores = contextFlag(app, "selfServiceStores") ?? false;
  // La demostración es otro despliegue, con sus propios stacks y su propia tabla:
  // nunca se sintetiza encima del negocio real.
  const prefix = demo ? "FiadoDemo" : "Fiado";

  const data = new DataStack(app, `${prefix}Data`, { env });
  const auth = new AuthStack(app, `${prefix}Auth`, { env, selfSignUp: selfServiceStores });
  const api = new ApiStack(app, `${prefix}Api`, {
    env,
    table: data.table,
    userPool: auth.userPool,
    userPoolClient: auth.webClient,
    servicesSourcePath: props.servicesSourcePath ?? path.join(REPO_ROOT, "services", "src"),
    layerRequirementsPath:
      props.layerRequirementsPath ?? path.join(REPO_ROOT, "services", "layer"),
    // En la demostración el negocio no se elige: es siempre el de demostración.
    storeId: demo ? DEMO_STORE_ID : (contextString(app, "storeId") ?? "main"),
    webhookSecretFormat: webhookSecretFormat(app),
    storeName: demo ? DEMO_STORE_NAME : contextString(app, "storeName"),
    demo,
    peyApiKeyId: contextString(app, "peyApiKeyId"),
    webUrl: httpsUrl(app, "webUrl"),
    publicConcurrency: publicConcurrency(app),
    storeTimezone: contextString(app, "storeTimezone"),
    minPartialCents: minPartialCents(app),
    selfServiceStores,
  });
  const web = new WebStack(app, `${prefix}Web`, {
    env,
    apiUrl: api.apiUrl,
    userPool: auth.userPool,
    userPoolClient: auth.webClient,
    webAssetPath: props.webAssetPath ?? path.join(REPO_ROOT, "web", "out"),
    contentSecurityPolicy: contentSecurityPolicyMode(app),
    publicLanding: contextFlag(app, "publicLanding"),
    selfServiceStores,
  });

  return { data, auth, api, web };
}

/**
 * Contexto `demoMode`: "true" sintetiza la tienda de demostración. Con él valen
 * `demoPushAllowlist` (celulares de 10 dígitos separados por comas; vacía por
 * defecto) y `demoDailyChargeLimit` (tope diario de cobros; 200 por defecto).
 * Esos dos contextos sin `demoMode` son un error: no se ignoran en silencio.
 */
function demoSettings(app: App): DemoSettings | undefined {
  const mode = contextString(app, "demoMode") ?? "false";
  if (mode !== "true" && mode !== "false") {
    throw new Error(`demoMode debe ser "true" o "false", no "${mode}"`);
  }
  const allowlist = contextString(app, "demoPushAllowlist");
  const limit = contextString(app, "demoDailyChargeLimit");
  if (mode === "false") {
    if (allowlist !== undefined || limit !== undefined) {
      throw new Error("demoPushAllowlist y demoDailyChargeLimit solo valen con demoMode=true");
    }
    return undefined;
  }
  const pushAllowlist = (allowlist ?? "")
    .split(",")
    .map((phone) => phone.trim())
    .filter((phone) => phone !== "");
  for (const phone of pushAllowlist) {
    if (!/^\d{10}$/.test(phone)) {
      throw new Error("demoPushAllowlist debe traer celulares de 10 dígitos separados por comas");
    }
  }
  const dailyChargeLimit = limit === undefined ? DEFAULT_DEMO_DAILY_CHARGE_LIMIT : Number(limit);
  if (!Number.isInteger(dailyChargeLimit) || dailyChargeLimit < 1) {
    throw new Error(`demoDailyChargeLimit debe ser un entero mayor a cero, no "${limit}"`);
  }
  return { pushAllowlist, dailyChargeLimit };
}

/**
 * Contexto `contentSecurityPolicy`: "report-only" (por defecto: la política viaja
 * sin bloquear nada), "enforce" (se aplica) u "off" (no se manda).
 */
function contentSecurityPolicyMode(app: App): ContentSecurityPolicyMode | undefined {
  const value = contextString(app, "contentSecurityPolicy");
  if (value === undefined) return undefined;
  if (value !== "enforce" && value !== "report-only" && value !== "off") {
    throw new Error(
      `contentSecurityPolicy debe ser "enforce", "report-only" u "off", no "${value}"`,
    );
  }
  return value;
}

/** Contexto `peyWebhookSecretFormat`: "base64" (por defecto, el estándar) o "text". */
function webhookSecretFormat(app: App): "base64" | "text" {
  const value = contextString(app, "peyWebhookSecretFormat") ?? "base64";
  if (value !== "base64" && value !== "text") {
    throw new Error(`peyWebhookSecretFormat debe ser "base64" o "text", no "${value}"`);
  }
  return value;
}

/**
 * Contexto `publicConcurrency`: concurrencia reservada de la Lambda pública.
 * Apagada por defecto: sin el contexto, o con 0, no se reserva nada. Una cuenta
 * nueva de AWS suele traer una cuota de ejecuciones simultáneas tan baja que
 * reservar hace fallar el despliegue.
 */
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

/**
 * Un interruptor del contexto: `-c clave=true` o `-c clave=false`. Ausente deja
 * el valor por omisión de quien lo usa.
 */
function contextFlag(app: App, key: string): boolean | undefined {
  const value: unknown = app.node.tryGetContext(key);
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new Error(`${key} debe ser "true" o "false", no "${String(value)}"`);
}

/** Lee configuración de `cdk.json` o de `-c clave=valor`. Vacío cuenta como ausente. */
function contextString(app: App, key: string): string | undefined {
  const value: unknown = app.node.tryGetContext(key);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
