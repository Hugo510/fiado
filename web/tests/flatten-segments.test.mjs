// La exportación compilada en Windows deja los datos de cada pantalla en
// carpetas; el sitio debe subirlos con el nombre que el navegador pide.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { flattenSegments } from "../scripts/flatten-segments.mjs";

function site(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fiado-out-"));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, ...name.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

test("aplana los datos de pantalla que Windows deja en carpetas", () => {
  const root = site({
    "index.html": "inicio",
    "__next.__PAGE__.txt": "raíz",
    "privacidad/index.html": "privacidad",
    "privacidad/__next._tree.txt": "árbol",
    "privacidad/__next.privacidad/__PAGE__.txt": "página",
    "pago/listo/__next.pago/listo/__PAGE__.txt": "listo",
    "pago/listo/__next.pago/listo.txt": "segmento",
  });

  assert.deepEqual(flattenSegments(root), [
    "pago/listo/__next.pago.listo.__PAGE__.txt",
    "pago/listo/__next.pago.listo.txt",
    "privacidad/__next.privacidad.__PAGE__.txt",
  ]);
  const read = (name) => readFileSync(path.join(root, ...name.split("/")), "utf8");
  assert.equal(read("privacidad/__next.privacidad.__PAGE__.txt"), "página");
  assert.equal(read("pago/listo/__next.pago.listo.__PAGE__.txt"), "listo");
  assert.equal(read("pago/listo/__next.pago.listo.txt"), "segmento");
  assert.equal(existsSync(path.join(root, "privacidad", "__next.privacidad")), false);
  assert.equal(existsSync(path.join(root, "pago", "listo", "__next.pago")), false);
  // Lo demás no se toca.
  assert.equal(read("__next.__PAGE__.txt"), "raíz");
  assert.equal(read("privacidad/__next._tree.txt"), "árbol");
});

test("no mueve nada en una exportación bien nombrada, ni al repetirse", () => {
  const root = site({
    "index.html": "inicio",
    "cliente/__next.cliente.__PAGE__.txt": "página",
    "_next/static/chunks/a.js": "código",
  });
  assert.deepEqual(flattenSegments(root), []);
  assert.deepEqual(flattenSegments(root), []);
});
