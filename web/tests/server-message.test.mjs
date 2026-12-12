// Lo que se le dice a la persona cuando la API falla: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import { serverMessage } from "../src/lib/serverMessage.ts";

test("un error de Fiado trae su código y su mensaje en español: se muestra tal cual", () => {
  assert.equal(
    serverMessage(409, { code: "CHANNEL_UNAVAILABLE", message: "Por ahora no se pueden crear links de pago." }),
    "Por ahora no se pueden crear links de pago.",
  );
});

test("un 500 sin código nunca muestra el texto en inglés de la plataforma", () => {
  const shown = serverMessage(500, { message: "Internal Server Error" });
  assert.equal(shown, "Algo falló de nuestro lado. Intenta de nuevo en un momento.");
  assert.equal(serverMessage(502, {}), shown);
  assert.equal(serverMessage(503, { message: "Service Unavailable" }), shown);
});

test("demasiadas consultas y los demás errores sin código tienen su frase", () => {
  assert.match(serverMessage(429, { message: "Too Many Requests" }), /demasiadas consultas/);
  assert.equal(serverMessage(403, { message: "Forbidden" }), "La operación no se pudo completar.");
  assert.equal(serverMessage(400, { code: "X" }), "La operación no se pudo completar.");
});
