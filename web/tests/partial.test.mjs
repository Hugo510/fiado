// Reglas de un abono en pantalla: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import { partialAmountProblem } from "../src/lib/partial.ts";

const problem = (cents, available = 20_000, minimum = 1_000) =>
  partialAmountProblem(cents, available, minimum);

test("un abono entre el mínimo y lo disponible se puede cobrar", () => {
  assert.equal(problem(1_000), null);
  assert.equal(problem(10_000), null);
  assert.equal(problem(20_000), null);
});

test("sin monto, por debajo del mínimo o por encima de lo disponible se explica por qué", () => {
  assert.equal(problem(null), "EMPTY");
  assert.equal(problem(999), "BELOW_MINIMUM");
  assert.equal(problem(20_001), "ABOVE_AVAILABLE");
});

test("pagar todo lo disponible no tiene mínimo", () => {
  assert.equal(problem(450, 450), null);
  assert.equal(problem(449, 450), "BELOW_MINIMUM");
});
