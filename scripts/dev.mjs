#!/usr/bin/env node
// Entorno local de Fiado con un solo comando: npm run dev
//
//   1. Crea .env.local a partir de .env.example si no existe.
//   2. Levanta DynamoDB Local con Docker y crea la tabla.
//   3. Escribe web/public/config.json apuntando a la API local.
//   4. Arranca la API local y Next.js, y los detiene juntos con Ctrl+C.
//
// Opciones: --no-web (solo API), --no-docker (DynamoDB Local ya está en marcha),
// --demo (la tienda de demostración: segundo entorno, con sus puertos, su tabla
// y DEMO_MODE; puede correr junto al normal).
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import { ROOT, SERVICES, findPython, pythonEnv } from "./python.mjs";

const flags = new Set(process.argv.slice(2));
const WEB = path.join(ROOT, "web");
const ENV_FILE = path.join(ROOT, ".env.local");
const DEMO = flags.has("--demo");
const DEMO_ENV_FILE = path.join(ROOT, ".env.demo.local");
// Lo que distingue al entorno de demostración. El negocio no se elige.
const DEMO_OVERRIDES = {
  DEMO_MODE: "1",
  // La demostración es un solo negocio: no admite el alta de tiendas.
  SELF_SERVICE_STORES: "0",
  STORE_ID: "tienda-de-demostracion",
  STORE_NAME: "Tienda El Girasol",
  TABLE_NAME: "fiado-demo-local",
  LOCAL_API_PORT: "8788",
  LOCAL_WEB_PORT: "3100",
  PEY_SIMULATOR_STATE: ".local/pey-simulator-demo.json",
  FIADO_SIMULATED_CLOCK: ".local/reloj-demo.json",
};
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function log(message) {
  console.log(`[dev] ${message}`);
}

function fail(message) {
  console.error(`[dev] ${message}`);
  process.exit(1);
}

function readEnv(file) {
  const values = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (match && !line.trim().startsWith("#")) values[match[1]] = match[2];
  }
  return values;
}

function waitForPort(port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ port, host: "127.0.0.1" });
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`El puerto ${port} no respondió`));
        else setTimeout(attempt, 500);
      });
    };
    attempt();
  });
}

// 1. Configuración local.
if (!existsSync(ENV_FILE)) {
  copyFileSync(path.join(ROOT, ".env.example"), ENV_FILE);
  log("Creé .env.local a partir de .env.example (modo simulador).");
}
let env = readEnv(ENV_FILE);
// Un .env.local anterior a Mi cuenta no trae la llave de enlaces: se agrega la
// ficticia de .env.example, que solo sirve en local.
if (!env.LINK_SIGNING_KEY) {
  const example = readEnv(path.join(ROOT, ".env.example")).LINK_SIGNING_KEY;
  appendFileSync(ENV_FILE, `\n# Llave ficticia para firmar enlaces en local.\nLINK_SIGNING_KEY=${example}\n`);
  log("Agregué LINK_SIGNING_KEY (valor ficticio) a .env.local.");
  env = readEnv(ENV_FILE);
}
// Lo mismo con el reloj simulado, que llegó con el día de pago.
if (!env.FIADO_SIMULATED_CLOCK) {
  const example = readEnv(path.join(ROOT, ".env.example")).FIADO_SIMULATED_CLOCK;
  appendFileSync(ENV_FILE, `\n# Reloj simulado de desarrollo (día de pago).\nFIADO_SIMULATED_CLOCK=${example}\n`);
  log("Agregué FIADO_SIMULATED_CLOCK a .env.local.");
  env = readEnv(ENV_FILE);
}
// Y con el alta de tiendas: en local nace encendida.
if (env.SELF_SERVICE_STORES === undefined) {
  appendFileSync(ENV_FILE, "\n# Alta de tiendas nuevas (ver .env.example).\nSELF_SERVICE_STORES=1\n");
  log("Agregué SELF_SERVICE_STORES=1 a .env.local.");
  env = readEnv(ENV_FILE);
}
if (env.FIADO_ENV !== "local") fail("FIADO_ENV debe ser 'local' en .env.local.");
if (env.DEMO_MODE && env.DEMO_MODE !== "0") {
  fail("DEMO_MODE no va en .env.local: la demostración se arranca con `npm run dev:demo`.");
}
// El entorno de demostración vive en su propio archivo, generado en cada
// arranque: lo de .env.local más lo que lo distingue. Los comandos lo eligen
// con FIADO_ENV_FILE.
const processEnv = {};
if (DEMO) {
  env = {
    DEMO_PUSH_ALLOWLIST: "",
    DEMO_DAILY_CHARGE_LIMIT: "",
    ...env,
    ...DEMO_OVERRIDES,
    // Puertos y lista de celulares se pueden cambiar desde la terminal.
    ...(process.env.DEMO_API_PORT ? { LOCAL_API_PORT: process.env.DEMO_API_PORT } : {}),
    ...(process.env.DEMO_WEB_PORT ? { LOCAL_WEB_PORT: process.env.DEMO_WEB_PORT } : {}),
  };
  writeFileSync(
    DEMO_ENV_FILE,
    `# Generado por \`npm run dev:demo\`. No lo edites: cambia .env.local.\n${Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
  );
  processEnv.FIADO_ENV_FILE = DEMO_ENV_FILE;
}
const apiPort = Number(env.LOCAL_API_PORT || 8787);
const webPort = Number(env.LOCAL_WEB_PORT || 3000);
const dynamoPort = Number(new URL(env.AWS_ENDPOINT_URL_DYNAMODB).port || 8000);

// 2. DynamoDB Local y su tabla.
if (!flags.has("--no-docker")) {
  log("Levantando DynamoDB Local con Docker...");
  const compose = spawnSync("docker", ["compose", "up", "-d", "dynamodb"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (compose.error || compose.status !== 0) {
    fail("No pude ejecutar 'docker compose'. Abre Docker Desktop o usa --no-docker.");
  }
}
await waitForPort(dynamoPort).catch((error) => fail(`DynamoDB Local: ${error.message}`));

const python = findPython();
const table = spawnSync(python, ["-m", "fiado_local.table"], {
  cwd: SERVICES,
  env: pythonEnv(processEnv),
  stdio: "inherit",
});
if (table.status !== 0) fail("No pude crear la tabla. ¿Instalaste las dependencias de services/?");
if (DEMO) {
  // La demostración siempre arranca recién sembrada.
  const seeded = spawnSync(python, ["-m", "fiado_local.demo"], {
    cwd: SERVICES,
    env: pythonEnv(processEnv),
    stdio: "inherit",
  });
  if (seeded.status !== 0) fail("No pude sembrar la tienda de demostración.");
}

// 3. Configuración de la web: misma forma que el config.json que genera CDK.
mkdirSync(path.join(WEB, "public"), { recursive: true });
// La demostración tiene su propio archivo: los dos entornos comparten web/public.
const configName = DEMO ? "config.demo.json" : "config.json";
writeFileSync(
  path.join(WEB, "public", configName),
  `${JSON.stringify(
    {
      apiUrl: `http://localhost:${apiPort}`,
      region: "local",
      userPoolId: "local",
      userPoolClientId: "local",
      authMode: "dev",
      publicLanding: true,
      selfServiceStores: !DEMO && ["1", "true"].includes(env.SELF_SERVICE_STORES ?? ""),
    },
    null,
    2,
  )}\n`,
);

// 4. Procesos de larga duración.
const children = [];
function start(name, command, args, options) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  child.on("exit", (code) => {
    log(`${name} terminó (${code ?? "señal"}). Deteniendo el resto.`);
    shutdown(code ?? 1);
  });
  children.push(child);
}

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("API", python, ["-m", "fiado_local.server"], { cwd: SERVICES, env: pythonEnv(processEnv) });
await waitForPort(apiPort).catch((error) => fail(`API local: ${error.message}`));

if (!flags.has("--no-web")) {
  if (!existsSync(path.join(WEB, "node_modules"))) fail("Falta 'npm ci' en web/.");
  start("Web", npm, ["run", "dev", "--", "--port", String(webPort)], {
    cwd: WEB,
    shell: process.platform === "win32",
    // Dos servidores de Next.js sobre la misma carpeta necesitan su propia
    // carpeta de compilación y su propio config.json.
    ...(DEMO
      ? {
          env: {
            ...process.env,
            FIADO_NEXT_DIST: ".next-demo",
            NEXT_PUBLIC_FIADO_CONFIG: `/${configName}`,
          },
        }
      : {}),
  });
  log(`Web en http://localhost:${webPort}`);
}
log(`API en http://localhost:${apiPort} (pagos: ${env.FIADO_PAYMENTS_MODE}). Ctrl+C para detener.`);
log("Usuarios de desarrollo: 'Bearer dev-owner' y 'Bearer dev-employee'.");
if (DEMO) log("Tienda de demostración: DEMO_MODE activo, recién sembrada. `npm run demo:reset` la restablece.");
