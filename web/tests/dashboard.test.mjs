import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGE_LABEL,
  ageLabel,
  barPercent,
  lastPaidLabel,
  plural,
  weekdayLetter,
  weekdayName,
} from "../src/lib/dashboard.ts";

const DAY = 24 * 60 * 60;
const NOW = 1_800_000_000;

test("los cuatro grupos de antigüedad tienen su nombre", () => {
  assert.deepEqual(Object.values(AGE_LABEL), [
    "Hasta 7 días",
    "De 8 a 15 días",
    "De 16 a 30 días",
    "Más de 30 días",
  ]);
});

test("la edad de la nota más vieja se dice en días", () => {
  assert.equal(ageLabel(0), "de hoy");
  assert.equal(ageLabel(1), "desde ayer");
  assert.equal(ageLabel(2), "2 días");
  assert.equal(ageLabel(41), "41 días");
});

test("el último pago se dice como lo diría la dueña", () => {
  const cases = [
    [null, "sin pagos"],
    [undefined, "sin pagos"],
    [NOW, "pagó hoy"],
    [NOW - DAY + 1, "pagó hoy"],
    [NOW - DAY, "pagó ayer"],
    [NOW - 3 * DAY, "pagó hace 3 días"],
    [NOW - 13 * DAY, "pagó hace 13 días"],
    [NOW - 14 * DAY, "pagó hace 2 semanas"],
    [NOW - 21 * DAY, "pagó hace 3 semanas"],
    [NOW - 59 * DAY, "pagó hace 8 semanas"],
    [NOW - 60 * DAY, "pagó hace 2 meses"],
    [NOW + 500, "pagó hoy"],
  ];
  for (const [lastPaidAt, expected] of cases) {
    assert.equal(lastPaidLabel(lastPaidAt, NOW), expected);
  }
});

test("singular y plural", () => {
  assert.equal(plural(1, "cliente", "clientes"), "1 cliente");
  assert.equal(plural(0, "cliente", "clientes"), "0 clientes");
  assert.equal(plural(12, "nota", "notas"), "12 notas");
});

test("el día de la semana sale de la fecha, sin depender de la zona del dispositivo", () => {
  assert.equal(weekdayLetter("2026-12-11"), "Vi");
  assert.equal(weekdayName("2026-12-11"), "viernes");
  assert.deepEqual(
    ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-12", "2026-12-13"].map(
      weekdayLetter,
    ),
    ["Lu", "Ma", "Mi", "Ju", "Sá", "Do"],
  );
});

test("una barra con valor nunca queda invisible ni pasa del tope", () => {
  assert.equal(barPercent(0, 100), 0);
  assert.equal(barPercent(50, 0), 0);
  assert.equal(barPercent(-5, 100), 0);
  assert.equal(barPercent(1, 10_000), 4);
  assert.equal(barPercent(50, 100), 50);
  assert.equal(barPercent(100, 100), 100);
  assert.equal(barPercent(150, 100), 100);
});
