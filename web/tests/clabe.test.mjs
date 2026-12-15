// CLABE: 18 dígitos y dígito de control. Lógica pura.
import assert from "node:assert/strict";
import { test } from "node:test";

import { clabeControlDigit, clabeDigits, clabeProblem, formatClabe } from "../src/lib/clabe.ts";

// CLABE ficticia: 17 dígitos inventados más su dígito de control.
const BASE = "64618000000000001";
const VALID = `${BASE}${clabeControlDigit(BASE)}`;

test("una CLABE con su dígito de control pasa, con o sin espacios", () => {
  assert.equal(clabeProblem(VALID), null);
  assert.equal(clabeProblem(formatClabe(VALID)), null);
  assert.equal(clabeProblem("032180000118359719"), null);
});

test("dice cuántos dígitos faltan o sobran", () => {
  assert.match(clabeProblem(VALID.slice(0, 17)), /18 dígitos y llevas 17/);
  assert.match(clabeProblem(`${VALID}0`), /llevas 19/);
  assert.match(clabeProblem(""), /Escribe la CLABE/);
  assert.match(clabeProblem("64618000000000001A"), /solo lleva números/);
});

test("un dígito cambiado no pasa el dígito de control", () => {
  const wrong = `${BASE}${(clabeControlDigit(BASE) + 1) % 10}`;
  assert.match(clabeProblem(wrong), /no es válida/);
});

test("se muestra en grupos y se manda sin espacios", () => {
  assert.equal(formatClabe("032180000118359719"), "032 180 00011835971 9");
  assert.equal(clabeDigits("032 180-00011835971 9"), "032180000118359719");
  assert.equal(formatClabe("0321"), "032 1");
});
