// Enlaces públicos: lógica pura, sin navegador.
import assert from "node:assert/strict";
import { test } from "node:test";

import { accountUrl, fragmentValue, receiptUrl } from "../src/lib/links.ts";

test("el token sale del fragmento, nunca de la dirección", () => {
  assert.equal(fragmentValue("#t=abc.1.firma_-x", "t"), "abc.1.firma_-x");
  assert.equal(fragmentValue("#r=abc.firma", "r"), "abc.firma");
  assert.equal(fragmentValue("#r=abc.firma", "t"), "");
  assert.equal(fragmentValue("", "t"), "");
  assert.equal(fragmentValue("#", "t"), "");
  assert.equal(fragmentValue("#otra=1&t=%20abc%20", "t"), "abc");
});

test("los enlaces llevan el token en el fragmento", () => {
  assert.equal(
    accountUrl("https://fiado.example", "abc.1.firma"),
    "https://fiado.example/mi-cuenta/#t=abc.1.firma",
  );
  assert.equal(
    receiptUrl("https://fiado.example", "abc.firma"),
    "https://fiado.example/comprobante/#r=abc.firma",
  );
  for (const url of [accountUrl("https://x.example", "tok"), receiptUrl("https://x.example", "tok")]) {
    const parsed = new URL(url);
    assert.equal(parsed.search, "", "nada del token viaja al servidor");
    assert.doesNotMatch(parsed.pathname, /tok/);
  }
});
