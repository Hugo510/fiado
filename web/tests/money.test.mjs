// Pruebas del manejo de dinero en la web: todo en centavos enteros.
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatCents, parsePesos, sanitizePesosInput, splitCents } from "../src/lib/money.ts";

test("convierte pesos escritos a centavos sin perder precisión", () => {
  assert.equal(parsePesos("45"), 4500);
  assert.equal(parsePesos("45.5"), 4550);
  assert.equal(parsePesos("0.01"), 1);
  assert.equal(parsePesos("19.99"), 1999);
  assert.equal(parsePesos("$1,250.50"), 125050);
});

test("rechaza montos vacíos, en cero o mal escritos", () => {
  for (const input of ["", "0", "0.00", "abc", "1.234", "-5", "1.2.3", "."]) {
    assert.equal(parsePesos(input), null, input);
  }
});

test("limpia lo que se teclea en el campo de monto", () => {
  assert.equal(sanitizePesosInput("12a.3b45"), "12.34");
  assert.equal(sanitizePesosInput("1.2.3"), "1.23");
  assert.equal(sanitizePesosInput("123456789"), "1234567");
});

test("muestra centavos como pesos", () => {
  assert.equal(formatCents(30900), "$309.00");
  assert.deepEqual(splitCents(125050), { whole: "$1,250", fraction: "50" });
});
