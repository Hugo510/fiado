// Confirmación del celular antes de mandar un cobro: lógica pura.
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatPhone, lastFourDigits, pushDestination } from "../src/lib/phone.ts";

test("el celular se muestra como se dicta: 2, 4 y 4 dígitos", () => {
  assert.equal(formatPhone("5512345678"), "55 1234 5678");
  assert.equal(formatPhone("55-1234-5678"), "55 1234 5678");
  // Algo que no son 10 dígitos se deja como viene, sin inventar formato.
  assert.equal(formatPhone(" 12345 "), "12345");
});

test("la terminación sale igual del número completo que del enmascarado", () => {
  assert.equal(lastFourDigits("5512345678"), "5678");
  assert.equal(lastFourDigits("••• ••• 5678"), "5678");
});

test("el dueño confirma con el número completo y el empleado con 4 dígitos", () => {
  const owner = pushDestination({ phone: "5512345678", phoneMasked: "••• ••• 5678" });
  assert.deepEqual(owner, { full: "55 1234 5678", lastFour: "5678" });
  // Al empleado la API no le manda el número completo.
  const employee = pushDestination({ phoneMasked: "••• ••• 5678" });
  assert.deepEqual(employee, { full: null, lastFour: "5678" });
});
