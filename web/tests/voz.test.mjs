import assert from "node:assert/strict";
import { test } from "node:test";
import { amountInWords } from "../src/lib/bocina.ts";
import {
  amountClips,
  CLIP_IDS,
  CLIP_TEXTS,
  clipsText,
  manifestIsComplete,
  MAX_CLIP_CENTS,
  PAUSE,
  paymentClips,
} from "../src/lib/voz.ts";

const AMOUNTS = [
  [1, ["n-1", "centavo"], "un centavo"],
  [100, ["n-1", "peso"], "un peso"],
  [2_100, ["n-21", "pesos"], "veintiún pesos"],
  [8_550, ["n-85", "pesos", "con", "n-50", "centavos"], "ochenta y cinco pesos con cincuenta centavos"],
  [10_000, ["cien", "pesos"], "cien pesos"],
  [10_100, ["ciento", "n-1", "pesos"], "ciento un pesos"],
  [100_000, ["mil", "pesos"], "mil pesos"],
  [
    1_234_567,
    ["n-12", "mil", "c-300", "n-45", "pesos", "con", "n-67", "centavos"],
    "doce mil trescientos cuarenta y cinco pesos con sesenta y siete centavos",
  ],
  [101, ["n-1", "peso", "con", "n-1", "centavo"], "un peso con un centavo"],
  [3_100, ["n-31", "pesos"], "treinta y un pesos"],
  [2_100_000, ["n-21", "mil", "pesos"], "veintiún mil pesos"],
  [10_100_000, ["ciento", "n-1", "mil", "pesos"], "ciento un mil pesos"],
  [10_000_000, ["cien", "mil", "pesos"], "cien mil pesos"],
];

for (const [cents, clips, words] of AMOUNTS) {
  test(`${cents} centavos se arma con los clips de «${words}»`, () => {
    assert.deepEqual(amountClips(cents), clips);
    assert.equal(clipsText(clips), words);
  });
}

test("los clips dicen lo mismo que el monto en palabras, en todo el rango", () => {
  const samples = new Set([MAX_CLIP_CENTS]);
  for (let cents = 1; cents <= 120_000; cents += 1) samples.add(cents);
  for (let cents = 120_000; cents <= MAX_CLIP_CENTS; cents += 98_761) samples.add(cents);
  for (const cents of samples) {
    assert.equal(clipsText(amountClips(cents)), amountInWords(cents), `${cents}`);
  }
});

test("un monto que no se puede armar no se dice a medias", () => {
  for (const bad of [0, -1, 10.5, Number.NaN, MAX_CLIP_CENTS + 1]) {
    assert.equal(amountClips(bad), null);
  }
});

test("todo clip que usa un monto existe en el catálogo", () => {
  for (let cents = 1; cents <= MAX_CLIP_CENTS; cents += 7_919) {
    for (const clip of amountClips(cents)) assert.ok(clip in CLIP_TEXTS, clip);
  }
});

test("el catálogo trae los avisos, los números y las piezas del monto", () => {
  for (const id of [
    "recibiste", "pago-recibido", "nota-saldada", "se-pago-por-fuera", "hoy-cobraste",
    "cobro-enviado", "pago-por-revisar", "cien", "ciento", "c-200", "c-500", "c-900", "mil",
    "peso", "pesos", "con", "centavo", "centavos", "n-1", "n-99",
  ]) {
    assert.ok(CLIP_IDS.includes(id), id);
  } // prettier-ignore
  assert.equal(CLIP_TEXTS["n-1"], "un");
  assert.equal(CLIP_TEXTS["n-16"], "dieciséis");
  assert.equal(CLIP_TEXTS["n-21"], "veintiún");
  assert.equal(CLIP_TEXTS["n-45"], "cuarenta y cinco");
  assert.equal(CLIP_TEXTS["n-91"], "noventa y un");
  assert.equal(CLIP_TEXTS["c-500"], "quinientos");
  assert.equal(CLIP_IDS.length, 124);
  assert.ok(!CLIP_IDS.includes(PAUSE));
});

test("la frase de un pago: «Recibiste ochenta y cinco pesos con cincuenta centavos»", () => {
  const clips = paymentClips({ amountCents: 8_550 });
  assert.deepEqual(clips, ["recibiste", "n-85", "pesos", "con", "n-50", "centavos"]);
  assert.equal(clipsText(clips), "Recibiste ochenta y cinco pesos con cincuenta centavos");
});

test("un abono y un pago de demostración se anuncian como tales, con un respiro", () => {
  assert.deepEqual(paymentClips({ amountCents: 10_000, partial: true }), [
    "abono-recibido", PAUSE, "cien", "pesos",
  ]); // prettier-ignore
  const demo = paymentClips({ amountCents: 10_000, demo: true, partial: true });
  assert.deepEqual(demo, ["pago-de-demostracion", PAUSE, "cien", "pesos"]);
  assert.ok(!demo.includes("recibiste") && !demo.includes("pago-recibido"));
});

test("si el monto no se puede armar, solo se dice que llegó", () => {
  assert.deepEqual(paymentClips({ amountCents: MAX_CLIP_CENTS + 1 }), ["pago-recibido"]);
  assert.deepEqual(paymentClips({ amountCents: MAX_CLIP_CENTS + 1, partial: true }), ["abono-recibido"]);
  assert.deepEqual(paymentClips({ amountCents: MAX_CLIP_CENTS + 1, demo: true }), ["pago-de-demostracion"]);
});

test("el interruptor: solo un manifiesto con todos los clips enciende la Voz de Fiado", () => {
  const clips = Object.fromEntries(CLIP_IDS.map((id) => [id, { file: `${id}.mp3` }]));
  assert.equal(manifestIsComplete({ clips }), true);
  const withoutMil = Object.fromEntries(Object.entries(clips).filter(([id]) => id !== "mil"));
  assert.equal(manifestIsComplete({ clips: withoutMil }), false);
  assert.equal(manifestIsComplete({ clips: { ...clips, mil: { file: "../mil.mp3" } } }), false);
  assert.equal(manifestIsComplete({ clips: { ...clips, mil: { file: "https://otro.example/mil.mp3" } } }), false);
  for (const bad of [null, undefined, "<!doctype html>", {}, { clips: null }, []]) {
    assert.equal(manifestIsComplete(bad), false);
  }
});
