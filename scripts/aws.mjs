// Utilidades comunes de los comandos de despliegue. Ninguna lee ni escribe secretos.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./python.mjs";

export const INFRA = path.join(ROOT, "infra");
export const WEB = path.join(ROOT, "web");
/** Única región donde la cuenta del plan gratuito puede crear recursos. */
export const REGION = process.env.FIADO_REGION ?? "us-east-2";

export function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

/** Prefijo de los stacks y nombre de la variante. */
export function variant(demo) {
  return demo ? { prefix: "FiadoDemo", label: "demostración" } : { prefix: "Fiado", label: "normal" };
}

/** Ejecuta la CLI de AWS y devuelve su salida, o null si el comando falla. */
export function aws(args) {
  const result = spawnSync("aws", [...args, "--output", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail("No se encontró la CLI de AWS. Instala la versión 2.32 o posterior.");
  if (result.status !== 0) return null;
  const text = result.stdout.trim();
  return text === "" ? {} : JSON.parse(text);
}

/** Región que usarán la CLI de AWS y la de CDK en esta terminal. */
export function activeRegion() {
  const fromEnv = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  if (fromEnv) return fromEnv;
  const result = spawnSync("aws", ["configure", "get", "region"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

/** Comprueba credenciales y región. Devuelve el número de cuenta. */
export function requireAccount() {
  const region = activeRegion();
  if (region !== REGION) {
    fail(
      `La región activa es "${region || "ninguna"}" y debe ser ${REGION}.\n` +
        `  Corre: aws configure set region ${REGION} --profile fiado  (y usa AWS_PROFILE=fiado)`,
    );
  }
  const identity = aws(["sts", "get-caller-identity"]);
  if (!identity?.Account) {
    fail("No hay credenciales de AWS en esta terminal. Corre: aws login --profile fiado");
  }
  return identity.Account;
}

/** Salidas de un stack como objeto, o null si el stack no existe. */
export function stackOutputs(stackName) {
  const found = aws(["cloudformation", "describe-stacks", "--stack-name", stackName]);
  const stack = found?.Stacks?.[0];
  if (!stack) return null;
  return Object.fromEntries((stack.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
}

/** Imprime las salidas de los cuatro stacks de una variante. Devuelve cuántos existen. */
export function printOutputs(demo) {
  const { prefix } = variant(demo);
  let found = 0;
  for (const name of ["Data", "Auth", "Api", "Web"]) {
    const outputs = stackOutputs(`${prefix}${name}`);
    if (outputs === null) {
      console.log(`${prefix}${name}: no está desplegado`);
      continue;
    }
    found += 1;
    for (const [key, value] of Object.entries(outputs)) {
      // Las exportaciones entre stacks que genera CDK no le sirven a nadie aquí.
      if (key.startsWith("ExportsOutput")) continue;
      console.log(`${prefix}${name}.${key} = ${value}`);
    }
  }
  return found;
}

/** Ruta de la CLI de CDK instalada en infra/. Se ejecuta con Node, sin shell. */
export function cdkBin() {
  const bin = path.join(INFRA, "node_modules", "aws-cdk", "bin", "cdk");
  if (!existsSync(bin)) fail("Falta 'npm ci' en infra/.");
  return bin;
}
