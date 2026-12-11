// Teclado de montos y avatar: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import { amountEntry, amountKeyFromKeyboard, pressAmountKey, spokenAmount } from "../src/lib/amount.ts";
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

test("un centavo y diez centavos se escriben con la tecla de centavos", () => {
  assert.equal(type([".", "0", "1"]), "0.01");
  assert.equal(parsePesos(type([".", "0", "1"])), 1);
  assert.equal(parsePesos(type([".", "1"])), 10);
  assert.equal(parsePesos(type(["0", ".", "1", "0"])), 10);
  assert.equal(parsePesos(type(["1", "5"])), 1500);
  assert.equal(parsePesos(type(["1", "5", ".", "5"])), 1550);
});

test("tocar centavos sin escribirlos todavía no borra los pesos: 15. vale $15.00", () => {
  assert.equal(type(["1", "5", "."]), "15.");
  assert.equal(parsePesos(type(["1", "5", "."])), 1500);
  assert.equal(parsePesos("1,250."), 125000);
  // Sin pesos sigue sin ser un monto.
  assert.equal(parsePesos(type(["."])), null);
  assert.equal(parsePesos("."), null);
});

test("antes del punto el cursor está en los pesos y los centavos son sugerencia", () => {
  assert.deepEqual(amountEntry(""), {
    whole: "0",
    wholeIsHint: true,
    inCents: false,
    centsTyped: "",
    centsHint: "00",
  });
  assert.deepEqual(amountEntry("15"), {
    whole: "15",
    wholeIsHint: false,
    inCents: false,
    centsTyped: "",
    centsHint: "00",
  });
  assert.equal(amountEntry("1240").whole, "1,240");
});

test("al tocar el punto el cursor pasa a los centavos y lo que falta sigue sugerido", () => {
  assert.deepEqual(amountEntry("15."), {
    whole: "15",
    wholeIsHint: false,
    inCents: true,
    centsTyped: "",
    centsHint: "00",
  });
  // 15.5 se lee como 15.50: el cero que falta se sugiere, no se escribe.
  assert.deepEqual(amountEntry("15.5"), {
    whole: "15",
    wholeIsHint: false,
    inCents: true,
    centsTyped: "5",
    centsHint: "0",
  });
  assert.equal(amountEntry("15.50").centsHint, "");
  // Con el punto ya tocado, el cero de los pesos es de verdad.
  assert.equal(amountEntry("0.").wholeIsHint, false);
});

test("borrar los centavos regresa a los pesos sin perder lo escrito", () => {
  const typed = type(["1", "5", ".", "5", "0"]);
  assert.equal(pressAmountKey(typed, "del"), "15.5");
  assert.equal(type(["1", "5", ".", "5", "0", "del", "del"]), "15.");
  assert.equal(amountEntry("15.").inCents, true);
  const back = type(["1", "5", ".", "5", "0", "del", "del", "del"]);
  assert.equal(back, "15");
  assert.equal(amountEntry(back).inCents, false);
  // Y se puede seguir escribiendo pesos.
  assert.equal(pressAmountKey(back, "0"), "150");
  // El "0." que puso el propio punto se borra completo.
  assert.equal(type([".", "del"]), "");
  assert.equal(type(["0", ".", "0", "1", "del", "del", "del"]), "");
});

test("el tope es de cinco cifras de pesos y dos de centavos", () => {
  assert.equal(type(["9", "9", "9", "9", "9", "9"]), "99999");
  assert.equal(type(["9", "9", "9", "9", "9", ".", "9", "9", "9"]), "99999.99");
  assert.equal(parsePesos("99999.99"), 9999999);
});

test("el monto se dice en palabras para lectores de pantalla", () => {
  assert.equal(spokenAmount(""), "0 pesos");
  assert.equal(spokenAmount("15"), "15 pesos");
  assert.equal(spokenAmount("1"), "1 peso");
  assert.equal(spokenAmount("15."), "15 pesos, escribe los centavos");
  assert.equal(spokenAmount("15.5"), "15 pesos con 50 centavos");
  assert.equal(spokenAmount("15.50"), "15 pesos con 50 centavos");
  assert.equal(spokenAmount("0.01"), "1 centavo");
  assert.equal(spokenAmount("0.1"), "10 centavos");
  assert.equal(spokenAmount("1240.05"), "1,240 pesos con 5 centavos");
});

test("el teclado físico solo aporta dígitos, punto y borrar", () => {
  assert.equal(amountKeyFromKeyboard("7"), "7");
  assert.equal(amountKeyFromKeyboard("."), ".");
  // En teclados en español la tecla decimal escribe coma.
  assert.equal(amountKeyFromKeyboard(","), ".");
  const typed = ["1", "5", ",", "5"].map(amountKeyFromKeyboard);
  assert.equal(parsePesos(typed.reduce((buffer, key) => pressAmountKey(buffer, key), "")), 1550);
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
