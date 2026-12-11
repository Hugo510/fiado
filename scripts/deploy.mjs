#!/usr/bin/env node
// Despliega una variante de Fiado con sus dos pasadas:
//   npm run deploy -- --store-name "Abarrotes Ficticios"
//   npm run deploy:demo
//
// La dirección del sitio no existe hasta el primer despliegue y la API la
// necesita para cerrar CORS: si el sitio ya existe se usa su dirección, y si
// no, se despliega una vez sin ella y otra con ella.
//
// Opciones:
//   --demo               la tienda de demostración (stacks FiadoDemo*)
//   --store-name <n>     nombre del negocio; obligatorio en la variante normal
//   --web-url <url>      dirección del sitio; por defecto, la salida SiteUrl
//   --skip-build         no vuelve a compilar el sitio
//   --dry-run            muestra los comandos de CDK sin ejecutarlos
//   -c clave=valor       cualquier otro contexto de CDK; se repite en cada pasada
//   --yes                no pide confirmar los cambios de IAM (--require-approval never)
//
// No prepara la cuenta (cdk bootstrap) ni crea, lee o imprime secretos.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  INFRA,
  REGION,
  WEB,
  cdkBin,
  fail,
  printOutputs,
  requireAccount,
  stackOutputs,
  variant,
} from "./aws.mjs";

const options = parse(process.argv.slice(2));
const { prefix, label } = variant(options.demo);

if (options.demo && options.storeName) fail("--store-name no aplica a la demostración.");
if (!options.demo && !options.storeName) {
  fail('Falta --store-name "<nombre del negocio>". Se repite igual en cada despliegue.');
}

const account = requireAccount();
console.log(`Cuenta ${account}, región ${REGION}, variante ${label}.`);

if (stackOutputs("CDKToolkit") === null) {
  fail(
    "La cuenta no está preparada para CDK. Corre una sola vez, en infra/:\n" +
      `  npx cdk bootstrap aws://${account}/${REGION}`,
  );
}

if (!options.skipBuild) buildWeb();
if (!existsSync(path.join(WEB, "out", "index.html"))) {
  fail("No existe web/out/index.html. Compila el sitio: cd web && npm ci && npm run build");
}

let webUrl = options.webUrl ?? stackOutputs(`${prefix}Web`)?.SiteUrl;
if (webUrl) {
  deploy(webUrl);
} else {
  console.log("\nPrimera pasada: el sitio aún no existe, CORS queda abierto por ahora.");
  deploy(undefined);
  webUrl = options.dryRun ? "https://<SITE_URL>" : stackOutputs(`${prefix}Web`)?.SiteUrl;
  if (!webUrl) fail(`El despliegue terminó sin la salida ${prefix}Web.SiteUrl.`);
  console.log(`\nSegunda pasada, con webUrl=${webUrl}`);
  deploy(webUrl);
}

if (!options.dryRun) {
  console.log("\nSalidas:");
  printOutputs(options.demo);
}

function deploy(url) {
  const context = [
    ...(options.demo ? ["demoMode=true"] : [`storeName=${options.storeName}`]),
    ...(url ? [`webUrl=${url}`] : []),
    ...options.context,
  ];
  const args = [
    "deploy",
    "--all",
    ...context.flatMap((pair) => ["-c", pair]),
    ...(options.yes ? ["--require-approval", "never"] : []),
  ];
  console.log(`\n> cdk ${args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`);
  if (options.dryRun) return;
  // Con Node y sin shell: los nombres con espacios llegan intactos en Windows.
  const result = spawnSync(process.execPath, [cdkBin(), ...args], {
    cwd: INFRA,
    stdio: "inherit",
    env: { ...process.env, AWS_DEFAULT_REGION: REGION },
  });
  if (result.status !== 0) fail("cdk deploy falló. Nada más se ejecutó después.");
}

function buildWeb() {
  if (!existsSync(path.join(WEB, "node_modules"))) fail("Falta 'npm ci' en web/.");
  console.log("\nCompilando el sitio...");
  if (options.dryRun) return;
  const windows = process.platform === "win32";
  const result = spawnSync(windows ? "npm.cmd" : "npm", ["run", "build"], {
    cwd: WEB,
    stdio: "inherit",
    shell: windows,
  });
  if (result.status !== 0) fail("El sitio no compiló.");
}

function parse(args) {
  const parsed = { demo: false, skipBuild: false, dryRun: false, yes: false, context: [] };
  const reserved = new Set(["demoMode", "storeName", "webUrl"]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const value = () => {
      i += 1;
      if (args[i] === undefined) fail(`A ${arg} le falta su valor.`);
      return args[i];
    };
    if (arg === "--demo") parsed.demo = true;
    else if (arg === "--skip-build") parsed.skipBuild = true;
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--yes") parsed.yes = true;
    else if (arg === "--store-name") parsed.storeName = value();
    else if (arg === "--web-url") parsed.webUrl = value();
    else if (arg === "-c" || arg === "--context") {
      const pair = value();
      const key = pair.split("=")[0];
      if (!pair.includes("=")) fail(`El contexto "${pair}" debe ser clave=valor.`);
      if (reserved.has(key)) fail(`${key} se pasa con su propia opción, no con -c.`);
      parsed.context.push(pair);
    } else fail(`Opción desconocida: ${arg}`);
  }
  if (parsed.webUrl && !parsed.webUrl.startsWith("https://")) {
    fail("--web-url debe empezar con https://");
  }
  return parsed;
}
