#!/usr/bin/env node
// Cuentas de la tienda desplegada para la prueba de humo y para el jurado.
//
//   npm run cuentas:prod -- --user-pool-id <id del grupo de usuarios>
//
// Crea o actualiza tres cuentas ficticias (dominio .example) con la CLI de AWS:
// admin-create-user sin correo de invitación, admin-set-user-password permanente
// y su grupo. Se puede correr las veces que haga falta: no borra nada.
//
// Las contraseñas se generan al azar y viven SOLO en un archivo fuera del
// repositorio (por omisión ../fiado-secretos/cuentas.txt; se cambia con
// FIADO_CUENTAS). Si el archivo ya trae una cuenta, se reutiliza su contraseña.
// Este script nunca imprime una contraseña, ni en errores.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REGION, fail, requireAccount } from "./aws.mjs";
import { ROOT } from "./python.mjs";

/** Correo, grupo y nombre para mostrar. Todo ficticio. */
const ACCOUNTS = [
  ["prueba-humo@fiado.example", "owner", "Prueba de Humo"],
  ["duena@jurado.fiado.example", "owner", "Duena del Jurado"],
  ["empleado@jurado.fiado.example", "employee", "Empleado del Jurado"],
];

// Sin caracteres que se confunden al leerlos: 0 O o, 1 l I.
const LOWER = "abcdefghijkmnpqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const PASSWORD_LENGTH = 16;

function accountsFile() {
  return process.env.FIADO_CUENTAS ?? path.resolve(ROOT, "..", "fiado-secretos", "cuentas.txt");
}

/** Lee `correo = contraseña` por renglón. Los renglones con # son comentarios. */
function readAccounts(file) {
  const found = new Map();
  if (!existsSync(file)) return found;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(\S+)\s*$/.exec(line);
    if (match) found.set(match[1], match[2]);
  }
  return found;
}

function writeAccounts(file, passwords) {
  mkdirSync(path.dirname(file), { recursive: true });
  const lines = [
    "# Cuentas de Fiado en producción. Generado por scripts/cuentas-prod.mjs.",
    "# No lo copies al repositorio ni lo pegues en un chat.",
    ...[...passwords].map(([email, password]) => `${email} = ${password}`),
    "",
  ];
  writeFileSync(file, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
}

function pick(alphabet) {
  return alphabet[randomInt(alphabet.length)];
}

function newPassword() {
  const all = LOWER + UPPER + DIGITS;
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS)];
  while (chars.length < PASSWORD_LENGTH) chars.push(pick(all));
  // Mezcla de Fisher-Yates: las tres obligatorias no quedan siempre al principio.
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [chars[index], chars[other]] = [chars[other], chars[index]];
  }
  return chars.join("");
}

/** Corre `aws cognito-idp …`. Devuelve el código de error de AWS, o null si salió bien. */
function cognito(args, secret) {
  const result = spawnSync("aws", ["cognito-idp", ...args, "--region", REGION, "--output", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail("No se encontró la CLI de AWS.");
  if (result.status === 0) return { error: null, body: result.stdout.trim() ? JSON.parse(result.stdout) : {} };
  let message = (result.stderr || "").trim();
  if (secret) message = message.split(secret).join("***");
  const code = /\((\w+)\)/.exec(message)?.[1] ?? "Error";
  return { error: code, message };
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--user-pool-id");
  const pool = at >= 0 ? args[at + 1] : process.env.FIADO_USER_POOL_ID;
  if (!pool) fail("Falta --user-pool-id <id del grupo de usuarios>.");
  requireAccount();

  const file = accountsFile();
  const passwords = readAccounts(file);
  let generated = 0;
  for (const [email] of ACCOUNTS) {
    if (passwords.has(email)) continue;
    passwords.set(email, newPassword());
    generated += 1;
  }
  // El archivo se escribe antes de tocar Cognito: una contraseña puesta nunca se pierde.
  if (generated > 0 || !existsSync(file)) writeAccounts(file, passwords);

  for (const [email, group, name] of ACCOUNTS) {
    const password = passwords.get(email);
    const existing = cognito(["admin-get-user", "--user-pool-id", pool, "--username", email]);
    let created = false;
    if (existing.error === "UserNotFoundException") {
      const made = cognito([
        "admin-create-user",
        "--user-pool-id", pool,
        "--username", email,
        "--user-attributes",
        `Name=email,Value=${email}`,
        "Name=email_verified,Value=true",
        `Name=name,Value=${name}`,
        "--message-action", "SUPPRESS",
      ]); // prettier-ignore
      if (made.error) fail(`No se pudo crear ${email}: ${made.message}`);
      created = true;
    } else if (existing.error) {
      fail(`No se pudo consultar ${email}: ${existing.message}`);
    }
    const set = cognito(
      ["admin-set-user-password", "--user-pool-id", pool, "--username", email, "--password", password, "--permanent"],
      password,
    ); // prettier-ignore
    if (set.error) fail(`No se pudo fijar la contraseña de ${email}: ${set.message}`);
    const grouped = cognito([
      "admin-add-user-to-group", "--user-pool-id", pool, "--username", email, "--group-name", group,
    ]); // prettier-ignore
    if (grouped.error) fail(`No se pudo poner a ${email} en el grupo ${group}: ${grouped.message}`);
    console.log(`[cuentas:prod] ${email}: ${created ? "creada" : "ya existía, actualizada"} · grupo ${group}`);
  }
  console.log(
    `[cuentas:prod] Contraseñas ${generated > 0 ? `nuevas: ${generated}; ` : "reutilizadas; "}` +
      `están en ${file}. No se imprimen aquí.`,
  );
}

main();
