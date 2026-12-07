import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFolioInput, isCompleteFolio, receiptTitle } from "../src/lib/receipts.ts";

test("el folio toma su formato mientras se escribe", () => {
  assert.equal(formatFolioInput(""), "");
  assert.equal(formatFolioInput("f"), "F-");
  assert.equal(formatFolioInput("7k2"), "F-7K2");
  assert.equal(formatFolioInput("f7k2q93xh"), "F-7K2Q-93XH");
  assert.equal(formatFolioInput("F-7K2Q-93XH"), "F-7K2Q-93XH");
  assert.equal(formatFolioInput(" f 7k2q 93xh "), "F-7K2Q-93XH");
});

test("lo que sobra de un folio pegado se descarta", () => {
  assert.equal(formatFolioInput("F-7K2Q-93XH-ZZZZ"), "F-7K2Q-93XH");
});

test("solo un folio completo se puede buscar", () => {
  assert.equal(isCompleteFolio("F-7K2Q-93XH"), true);
  assert.equal(isCompleteFolio("F-7K2Q-93X"), false);
  assert.equal(isCompleteFolio("7K2Q-93XH"), false);
  assert.equal(isCompleteFolio(""), false);
});

test("un comprobante parcial es un abono; el completo, un pago", () => {
  assert.equal(receiptTitle({ kind: "PARTIAL" }), "Abono");
  assert.equal(receiptTitle({ kind: "FULL" }), "Pago");
});
