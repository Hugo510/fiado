import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_TOUR, TOUR_STEPS, parseTour, withStep } from "../src/lib/tour.ts";

test("el recorrido tiene los cinco pasos de la especificación, en orden", () => {
  assert.deepEqual(
    TOUR_STEPS.map((step) => step.title),
    [
      "Anota un fiado",
      "Cobra una parte",
      "Abre la cuenta del cliente",
      "Paga o simula el pago",
      "Comprueba el folio",
    ],
  );
});

test("lo guardado se lee tolerando basura del navegador", () => {
  assert.deepEqual(parseTour(null), EMPTY_TOUR);
  assert.deepEqual(parseTour("no es json"), EMPTY_TOUR);
  assert.deepEqual(parseTour('{"done":"todo"}'), EMPTY_TOUR);
  assert.deepEqual(parseTour('{"done":["pagar","inventado","anotar"],"hidden":true}'), {
    done: ["anotar", "pagar"],
    hidden: true,
  });
  assert.equal(parseTour('{"done":[],"hidden":"sí"}').hidden, false);
});

test("marcar un paso lo agrega una sola vez y en el orden del recorrido", () => {
  let state = withStep(EMPTY_TOUR, "pagar");
  state = withStep(state, "anotar");
  assert.deepEqual(state.done, ["anotar", "pagar"]);
  assert.equal(withStep(state, "anotar"), state, "repetirlo no cambia nada");
  assert.equal(withStep(state, "inventado"), state);
  assert.deepEqual(withStep(state, "anotar", false).done, ["pagar"]);
  assert.equal(withStep(EMPTY_TOUR, "anotar", false), EMPTY_TOUR);
});

test("ocultar la tarjeta no pierde el avance", () => {
  const state = { ...withStep(EMPTY_TOUR, "cobrar"), hidden: true };
  assert.deepEqual(parseTour(JSON.stringify(state)), { done: ["cobrar"], hidden: true });
});
