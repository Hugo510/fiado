#!/usr/bin/env node
// Corrige la exportación estática cuando se compila en Windows.
//
// Next.js guarda los datos de cada pantalla en archivos como
//   out/privacidad/__next.privacidad.__PAGE__.txt
// y el navegador los pide con ese nombre al precargar un enlace. El nombre sale
// de una ruta relativa cambiando "/" por "."; en Windows la ruta trae "\" y el
// archivo queda dentro de una carpeta:
//   out/privacidad/__next.privacidad/__PAGE__.txt
// El sitio subido desde Windows responde entonces 404 a cada precarga. Este
// paso deja los archivos con el nombre que el navegador pide. En Linux y macOS
// no encuentra nada que mover.
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PREFIX = "__next.";

/** Archivos dentro de `directory`, como listas de partes relativas. */
function filesUnder(directory, parts = []) {
  return readdirSync(path.join(directory, ...parts), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(directory, [...parts, entry.name]) : [[...parts, entry.name]],
  );
}

/** Aplana las carpetas `__next.*` de `outDir`. Devuelve los archivos que movió. */
export function flattenSegments(outDir) {
  const moved = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(directory, entry.name);
      if (!entry.name.startsWith(PREFIX)) {
        visit(full);
        continue;
      }
      for (const parts of filesUnder(full)) {
        const target = path.join(directory, [entry.name, ...parts].join("."));
        renameSync(path.join(full, ...parts), target);
        moved.push(path.relative(outDir, target).split(path.sep).join("/"));
      }
      rmSync(full, { recursive: true });
    }
  };
  visit(outDir);
  return moved.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] ?? "out");
  if (!existsSync(outDir)) {
    console.error(`No existe ${outDir}. Compila primero el sitio.`);
    process.exit(1);
  }
  const moved = flattenSegments(outDir);
  if (moved.length > 0) console.log(`Datos de pantalla renombrados: ${moved.length}`);
}
