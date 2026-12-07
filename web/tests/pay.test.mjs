// Pagar desde su celular: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FAST_POLL_MS,
  GRACE_SECONDS,
  SLOW_POLL_MS,
  chargeRequest,
  payableCents,
  pollDelayMs,
} from "../src/lib/pay.ts";

test("pregunta cada 3 s dos minutos, luego cada 10 s, y se detiene al vencer", () => {
  const created = 1_000;
  const validUntil = created + 600;
  assert.equal(pollDelayMs(created, validUntil, created), FAST_POLL_MS);
  assert.equal(pollDelayMs(created, validUntil, created + 119), FAST_POLL_MS);
  assert.equal(pollDelayMs(created, validUntil, created + 120), SLOW_POLL_MS);
  assert.equal(pollDelayMs(created, validUntil, validUntil + GRACE_SECONDS), SLOW_POLL_MS);
  assert.equal(pollDelayMs(created, validUntil, validUntil + GRACE_SECONDS + 1), null);
});

test("qué cantidad se puede pagar", () => {
  assert.equal(payableCents({ all: true }, 20_000, 1_000), 20_000);
  assert.equal(payableCents({ all: true }, 0, 1_000), null);
  assert.equal(payableCents({ all: false, cents: null }, 20_000, 1_000), null);
  assert.equal(payableCents({ all: false, cents: 999 }, 20_000, 1_000), null);
  assert.equal(payableCents({ all: false, cents: 1_000 }, 20_000, 1_000), 1_000);
  assert.equal(payableCents({ all: false, cents: 20_001 }, 20_000, 1_000), null);
  // Pagar todo lo disponible no tiene mínimo.
  assert.equal(payableCents({ all: false, cents: 500 }, 500, 1_000), 500);
});

test("pagar todo viaja como all; una parte, con su monto", () => {
  assert.deepEqual(chargeRequest({ all: true }, 20_000, "PUSH"), { channel: "PUSH", all: true });
  assert.deepEqual(chargeRequest({ all: false, cents: 20_000 }, 20_000, "QR"), {
    channel: "QR",
    all: true,
  });
  assert.deepEqual(chargeRequest({ all: false, cents: 5_000 }, 20_000, "QR"), {
    channel: "QR",
    amountCents: 5_000,
  });
});
