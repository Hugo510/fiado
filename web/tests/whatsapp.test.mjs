// Enlace de WhatsApp con texto prellenado: lógica pura.
import assert from "node:assert/strict";
import { test } from "node:test";

import { whatsappUrl } from "../src/lib/whatsapp.ts";

test("sin celular, WhatsApp pregunta a quién mandarlo", () => {
  assert.equal(whatsappUrl("Hola"), "https://wa.me/?text=Hola");
  assert.equal(whatsappUrl("Hola", null), "https://wa.me/?text=Hola");
});

test("con celular de 10 dígitos abre ese chat con la lada de México", () => {
  assert.equal(whatsappUrl("Hola", "5500000101"), "https://wa.me/525500000101?text=Hola");
  assert.equal(whatsappUrl("Hola", "55 0000 0101"), "https://wa.me/525500000101?text=Hola");
});

test("un celular enmascarado o incompleto no se usa", () => {
  assert.equal(whatsappUrl("Hola", "•••• 0101"), "https://wa.me/?text=Hola");
  assert.equal(whatsappUrl("Hola", "550000010"), "https://wa.me/?text=Hola");
});

test("el texto viaja codificado: acentos, signos, saltos y el enlace", () => {
  const url = whatsappUrl("Chela, debes $80.00 & más: https://fiado.example/mi-cuenta/?t=abc#x");
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://wa.me/");
  assert.equal(
    parsed.searchParams.get("text"),
    "Chela, debes $80.00 & más: https://fiado.example/mi-cuenta/?t=abc#x",
  );
  assert.equal(url.includes(" "), false);
});
