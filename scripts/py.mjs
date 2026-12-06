#!/usr/bin/env node
// Ejecuta Python con el entorno del proyecto: node scripts/py.mjs -m fiado_local.emit normal
import { spawnSync } from "node:child_process";
import { SERVICES, findPython, pythonEnv } from "./python.mjs";

const result = spawnSync(findPython(), process.argv.slice(2), {
  cwd: SERVICES,
  env: pythonEnv(),
  stdio: "inherit",
});
process.exit(result.status ?? 1);
