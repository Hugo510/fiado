import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DISPUTE_REASONS,
  closedDebtLabel,
  disputeNoticeText,
  disputeOutcomeLabel,
  disputeReasonLabel,
} from "../src/lib/disputes.ts";

test("los tres motivos se ofrecen en orden y con las palabras del cliente", () => {
  assert.deepEqual(DISPUTE_REASONS, ["NOT_ME", "WRONG_AMOUNT", "ALREADY_PAID"]);
  assert.deepEqual(
    DISPUTE_REASONS.map((reason) => disputeReasonLabel(reason)),
    ["No fui yo", "El monto no es", "Ya la pagué"],
  );
});

test("la tienda lee el motivo en tercera persona", () => {
  assert.equal(disputeReasonLabel("NOT_ME", "store"), "Dice que no fue");
  assert.equal(disputeReasonLabel("WRONG_AMOUNT", "store"), "Dice que el monto no es");
  assert.equal(disputeReasonLabel("ALREADY_PAID", "store"), "Dice que ya la pagó");
});

test("un motivo desconocido o ausente no rompe la pantalla", () => {
  assert.equal(disputeReasonLabel(null), "No la reconozco");
  assert.equal(disputeReasonLabel("OTRO", "store"), "No la reconoce");
  assert.equal(disputeReasonLabel("constructor"), "No la reconozco");
});

test("el cliente solo ve el resultado cuando la nota se mantiene", () => {
  assert.equal(disputeOutcomeLabel("KEPT"), "La tienda la revisó: se mantiene");
  assert.equal(disputeOutcomeLabel("CANCELLED"), null);
  assert.equal(disputeOutcomeLabel(null), null);
});

test("el historial dice cómo se cerró cada nota", () => {
  const closed = (status, forgiveReason, paidCents) =>
    closedDebtLabel({ status, forgiveReason, paidCents, paidText: "$40.00" });
  assert.equal(closed("PAID", null, 9000), "Pagado");
  assert.equal(closed("CANCELLED", null, 0), "Cancelado");
  assert.equal(closed("FORGIVEN", "FORGIVEN", 4000), "Pagó $40.00, se perdonó el resto");
  assert.equal(closed("FORGIVEN", "FORGIVEN", 0), "Perdonado");
  assert.equal(closed("FORGIVEN", "SETTLED_OUTSIDE", 0), "Se pagó por fuera");
  assert.equal(
    closed("FORGIVEN", "SETTLED_OUTSIDE", 4000),
    "Pagó $40.00 con CoDi, el resto por fuera",
  );
  // Notas cerradas antes de que existiera el motivo: se leen como perdonadas.
  assert.equal(closed("FORGIVEN", null, 4000), "Pagó $40.00, se perdonó el resto");
});

test("el aviso de mostrador de una duda no habla de pago", () => {
  assert.equal(disputeNoticeText("Lupita", "$90.00"), "Lupita no reconoce una nota de $90.00");
  assert.equal(disputeNoticeText("", "$90.00"), "Un cliente no reconoce una nota de $90.00");
});
