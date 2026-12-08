// Día de pago: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PAYDAY_HOURS,
  dueDateLabel,
  paydayLabel,
  paydayReady,
  paydayRequest,
  todayStatusLabel,
} from "../src/lib/payday.ts";

test("cómo se dice cada día de pago", () => {
  assert.equal(paydayLabel({ frequency: "WEEKLY", day: 5 }), "cada viernes");
  assert.equal(paydayLabel({ frequency: "BIWEEKLY", day: null }), "cada quincena");
  assert.equal(paydayLabel({ frequency: "MONTHLY", day: 5 }), "el día 5 de cada mes");
  assert.equal(paydayLabel({ frequency: "MONTHLY", day: "LAST" }), "el último día de cada mes");
});

test("la semana y el mes necesitan su día antes de guardar", () => {
  assert.equal(paydayReady({ frequency: "WEEKLY", day: null }), false);
  assert.equal(paydayReady({ frequency: "WEEKLY", day: 7 }), true);
  assert.equal(paydayReady({ frequency: "WEEKLY", day: 8 }), false);
  assert.equal(paydayReady({ frequency: "BIWEEKLY", day: null }), true);
  assert.equal(paydayReady({ frequency: "MONTHLY", day: 28 }), true);
  assert.equal(paydayReady({ frequency: "MONTHLY", day: 29 }), false);
  assert.equal(paydayReady({ frequency: "MONTHLY", day: "LAST" }), true);
});

test("la quincena viaja sin día y el último del mes como LAST", () => {
  assert.deepEqual(paydayRequest({ frequency: "BIWEEKLY", day: null }, false), {
    frequency: "BIWEEKLY",
    autoPush: false,
  });
  assert.deepEqual(paydayRequest({ frequency: "MONTHLY", day: "LAST" }, true), {
    frequency: "MONTHLY",
    day: "LAST",
    autoPush: true,
  });
  assert.deepEqual(paydayRequest({ frequency: "WEEKLY", day: 5 }, true), {
    frequency: "WEEKLY",
    day: 5,
    autoPush: true,
  });
});

test("las horas ofrecidas quedan fuera del horario de silencio", () => {
  assert.equal(PAYDAY_HOURS[0], 8);
  assert.equal(PAYDAY_HOURS.at(-1), 20);
});

test("la fecha siguiente y los estados de «Hoy cobran»", () => {
  assert.equal(dueDateLabel("2026-12-11"), "viernes, 11 de diciembre");
  const row = (status, extra = {}) =>
    todayStatusLabel({ status, scheduledHour: null, attempts: 0, sentAt: null, paidAt: null, ...extra });
  // Horas locales del equipo: la pantalla dice la hora como la ve el negocio.
  const at = (hour, minute) => new Date(2026, 11, 11, hour, minute).getTime() / 1000;
  assert.equal(row("SCHEDULED", { scheduledHour: 10 }), "Programado para las 10:00");
  assert.equal(row("SCHEDULED", { scheduledHour: 18, attempts: 1 }), "Programado para las 18:00");
  assert.equal(row("SENT", { attempts: 1, sentAt: at(10, 0) }), "Cobro enviado · 10:00");
  assert.equal(row("SENT", { attempts: 2, sentAt: at(18, 0) }), "Segundo cobro enviado · 18:00");
  assert.equal(row("SENT", { sentAt: at(12, 7) }), "Cobro enviado · 12:07", "mandado a mano");
  assert.equal(row("SENT"), "Cobro enviado");
  assert.equal(row("PAID", { paidAt: at(10, 14) }), "Pagó a las 10:14");
  assert.equal(row("PAID"), "Pagó");
  assert.equal(row("NOT_PAID", { attempts: 2 }), "No pagó");
  assert.equal(row("FAILED"), "No se pudo mandar");
  assert.equal(row("NO_AUTO"), "Sin cobro automático");
});
