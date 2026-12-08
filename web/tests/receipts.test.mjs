import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatFolioInput,
  isCompleteFolio,
  paymentMethodLabel,
  receiptTitle,
} from "../src/lib/receipts.ts";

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

test("la forma de pago se dice según quién lee el comprobante", () => {
  assert.equal(paymentMethodLabel("PUSH", "PAYDAY", "tienda"), "Solicitud CoDi a su celular, en su día de pago");
  assert.equal(paymentMethodLabel("PUSH", "CUSTOMER", "cliente"), "Solicitud CoDi a tu celular, desde tu celular");
  assert.equal(paymentMethodLabel("PUSH", "PAYDAY", "cliente"), "Solicitud CoDi a tu celular, en tu día de pago");
  assert.equal(paymentMethodLabel("PUSH", "CUSTOMER", "publico"), "Solicitud CoDi al celular, desde el celular del cliente");
  assert.equal(paymentMethodLabel("QR", "COUNTER", "cliente"), "Código CoDi, en el mostrador");
  assert.equal(paymentMethodLabel("QR", null, "tienda"), "Código CoDi");
});

test("la forma de pago de un pago simulado no nombra a CoDi", () => {
  for (const channel of ["QR", "PUSH", "LINK"]) {
    for (const voice of ["tienda", "cliente", "publico"]) {
      const label = paymentMethodLabel(channel, "COUNTER", voice, true);
      assert.equal(label, "Pago simulado, en el mostrador");
      assert.ok(!label.includes("CoDi"));
    }
  }
  assert.equal(paymentMethodLabel("QR", null, "publico", true), "Pago simulado");
  assert.equal(paymentMethodLabel("QR", "COUNTER", "tienda"), "Código CoDi, en el mostrador");
});
