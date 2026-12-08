#!/usr/bin/env node
// Ejecuta Python con el entorno del proyecto: node scripts/py.mjs -m fiado_local.emit normal
import { spawnSync } from "node:child_process";
//
// --demo: el comando corre contra el entorno local de demostración (el archivo
//   que genera `npm run dev:demo`).
// --demo-accounts: comando de despliegue de la demostración; no usa el entorno local.
import path from "node:path";
import { ROOT, SERVICES, findPython, pythonEnv } from "./python.mjs";

const args = process.argv.slice(2);
const extra = {};
if (args[0] === "--demo") {
  args.shift();
  extra.FIADO_ENV_FILE = path.join(ROOT, ".env.demo.local");
} else if (args[0] === "--demo-accounts") {
  args.shift();
  extra.DEMO_MODE = "1";
}

const result = spawnSync(findPython(), args, {
  cwd: SERVICES,
  env: pythonEnv(extra),
  stdio: "inherit",
});
process.exit(result.status ?? 1);
