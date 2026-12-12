// La cuenta regresiva de un cobro usa la hora del servidor, no la del teléfono.
import assert from "node:assert/strict";
import { test } from "node:test";

import { countdown, serverNow, syncClock } from "../src/lib/time.ts";

test("sin sincronizar, la hora es la del dispositivo", () => {
  assert.equal(serverNow(1_000_000), 1_000);
});

test("un teléfono adelantado diez minutos sigue viendo la vigencia completa", () => {
  const server = 1_800_000_000;
  const phoneMs = (server + 600) * 1000;
  syncClock(server, phoneMs);
  const validUntil = server + 600;
  assert.equal(validUntil - serverNow(phoneMs), 600);
  assert.equal(countdown(validUntil - serverNow(phoneMs + 1_000)), "9:59");
});

test("una respuesta sin hora del servidor no cambia nada", () => {
  syncClock(1_800_000_000, 1_800_000_000_000);
  syncClock(undefined, 5);
  syncClock(Number.NaN, 5);
  assert.equal(serverNow(1_800_000_010_000), 1_800_000_010);
});
