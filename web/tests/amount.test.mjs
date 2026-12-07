// Teclado de montos y avatar: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import { amountKeyFromKeyboard, displayAmount, pressAmountKey } from "../src/lib/amount.ts";
import { AVATAR_TONES, avatarInitials, avatarTone } from "../src/lib/avatar.ts";
import { parsePesos } from "../src/lib/money.ts";

const type = (keys) => keys.reduce((buffer, key) => pressAmountKey(buffer, key), "");

test("el teclado arma el monto y parsePesos lo convierte a centavos", () => {
  assert.equal(type(["4", "5"]), "45");
  assert.equal(parsePesos(type(["4", "5"])), 4500);
  assert.equal(parsePesos(type(["1", "2", ".", "5"])), 1250);
  assert.equal(type([".", "5"]), "0.5");
  assert.equal(type(["0", "0", "7"]), "7");
});

test("no admite un segundo punto, un tercer centavo ni más de cinco cifras", () => {
  assert.equal(type(["1", ".", ".", "2", "3", "4"]), "1.23");
  assert.equal(type(["1", "2", "3", "4", "5", "6"]), "12345");
  assert.equal(type(["1", "2", "3", "4", "5", ".", "9", "9"]), "12345.99");
});

test("borrar quita la última tecla y vacío no es un monto", () => {
  assert.equal(type(["4", "5", ".", "del"]), "45");
  assert.equal(type(["4", "del", "del"]), "");
  assert.equal(parsePesos(type([])), null);
  assert.equal(parsePesos(type(["0", "."])), null);
});

test("lo escrito se muestra con miles y siempre dos centavos", () => {
  assert.deepEqual(displayAmount(""), { whole: "0", fraction: "00" });
  assert.deepEqual(displayAmount("1240.5"), { whole: "1,240", fraction: "50" });
  assert.deepEqual(displayAmount("45."), { whole: "45", fraction: "00" });
});

test("el teclado físico solo aporta dígitos, punto y borrar", () => {
  assert.equal(amountKeyFromKeyboard("7"), "7");
  assert.equal(amountKeyFromKeyboard(","), ".");
  assert.equal(amountKeyFromKeyboard("Backspace"), "del");
  assert.equal(amountKeyFromKeyboard("a"), null);
  assert.equal(amountKeyFromKeyboard("Enter"), null);
});

test("las iniciales ignoran el trato y toman nombre y apellido", () => {
  assert.equal(avatarInitials("Lupita Hernández"), "LH");
  assert.equal(avatarInitials("Don Chuy Ramírez"), "CR");
  assert.equal(avatarInitials("Señora Tere"), "T");
  assert.equal(avatarInitials("  beto  "), "B");
  assert.equal(avatarInitials("Don"), "D");
  assert.equal(avatarInitials(""), "?");
});

test("el color del avatar es estable para el mismo nombre", () => {
  const tone = avatarTone("Lupita Hernández");
  assert.ok(AVATAR_TONES.includes(tone));
  assert.equal(avatarTone("  lupita   hernandez "), tone);
  assert.equal(avatarTone("LUPITA HERNÁNDEZ"), tone);
  const names = ["Lupita Hernández", "Don Chuy Ramírez", "Beto Salgado", "Marisol Ortega", "Toño Becerra", "Señora Tere"];
  assert.ok(new Set(names.map(avatarTone)).size >= 3, "los nombres se reparten entre varios colores");
});
