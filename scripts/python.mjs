// Localiza el intérprete de Python del proyecto en Windows, macOS o Linux.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SERVICES = path.join(ROOT, "services");

/** Prefiere services/.venv; si no existe, el Python del sistema. */
export function findPython() {
  const candidates = [
    path.join(SERVICES, ".venv", "Scripts", "python.exe"),
    path.join(SERVICES, ".venv", "bin", "python"),
  ].filter(existsSync);
  for (const command of [...candidates, "python3", "python", "py"]) {
    const result = spawnSync(command, ["--version"], { stdio: "ignore" });
    if (!result.error && result.status === 0) return command;
  }
  throw new Error("No se encontró Python. Instala Python 3.13 y crea services/.venv (ver README).");
}

/** Entorno para ejecutar código de services/ sin instalarlo. */
export function pythonEnv(extra = {}) {
  const pythonPath = [path.join(SERVICES, "src"), path.join(SERVICES, "local"), SERVICES];
  return {
    ...process.env,
    PYTHONPATH: pythonPath.join(path.delimiter),
    PYTHONUNBUFFERED: "1",
    PYTHONUTF8: "1",
    ...extra,
  };
}
