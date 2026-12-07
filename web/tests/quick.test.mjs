// Pruebas del acceso rápido: una línea escrita de prisa se vuelve un fiado.
import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeText, parseQuickDebt } from "../src/lib/quick.ts";

test("separa a quién, cuánto y qué se lleva", () => {
  assert.deepEqual(parseQuickDebt("lupita 45 pan"), { name: "lupita", amountText: "45", concept: "Pan" });
  assert.deepEqual(parseQuickDebt("  Don Chuy  $98.50 tortillas y huevo "), {
    name: "Don Chuy",
    amountText: "98.50",
    concept: "Tortillas y huevo",
  });
});

test("el concepto puede faltar; la pantalla lo pide", () => {
  assert.deepEqual(parseQuickDebt("lupita 45"), { name: "lupita", amountText: "45", concept: "" });
});

test("sin nombre o sin monto válido no propone nada", () => {
  for (const input of ["", "lupita", "45 pan", "lupita pan", "lupita 0 pan", "lupita 1.234 pan", "lupita -5 pan"]) {
    assert.equal(parseQuickDebt(input), null, input);
  }
});

test("compara nombres sin acentos ni mayúsculas", () => {
  assert.equal(normalizeText("Señora Hernández"), "senora hernandez");
});
