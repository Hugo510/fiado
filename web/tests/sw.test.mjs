// Pruebas del service worker: carga public/sw.js en un entorno simulado y
// comprueba que solo guarda la interfaz. Se ejecutan con `npm test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const ORIGIN = "https://fiado.example";
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

function loadWorker() {
  const listeners = {};
  const stored = new Map();
  const cache = {
    addAll: async (paths) => paths.forEach((path) => stored.set(path, { ok: true, shell: path })),
    match: async (request) => stored.get(typeof request === "string" ? request : request.url),
    put: async (request, response) =>
      void stored.set(typeof request === "string" ? request : request.url, response),
  };
  const context = {
    URL,
    Promise,
    self: {
      location: { href: `${ORIGIN}/sw.js?v=prueba`, origin: ORIGIN },
      addEventListener: (type, listener) => void (listeners[type] = listener),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      open: async () => cache,
      keys: async () => ["fiado-ui-vieja", "fiado-ui-prueba", "otra-app"],
      delete: async (name) => void context.deleted.push(name),
    },
    deleted: [],
    fetch: async () => {
      throw new Error("sin conexión");
    },
  };
  vm.runInNewContext(`${source}\nthis.strategyFor = strategyFor;`, context);
  return { context, listeners, stored };
}

const get = (path, extra = {}) => ({
  method: "GET",
  mode: "cors",
  url: path.startsWith("http") ? path : `${ORIGIN}${path}`,
  ...extra,
});

test("nunca intercepta la API, los webhooks ni la configuración", () => {
  const { context } = loadWorker();
  for (const path of [
    "/api/customers",
    "/api/charges/1",
    "/public/account",
    "/public/receipt",
    "/webhooks/pey",
    "/config.json",
  ]) {
    assert.equal(context.strategyFor(get(path), ORIGIN), "ignore", path);
  }
});

test("nunca intercepta otro origen, que es donde vive la API", () => {
  const { context } = loadWorker();
  for (const url of [
    "https://abc123.execute-api.us-east-1.amazonaws.com/api/customers",
    "http://localhost:8787/api/health",
    "https://api.pey.mx/codi/qr",
  ]) {
    assert.equal(context.strategyFor(get(url), ORIGIN), "ignore", url);
  }
});

test("nunca intercepta escrituras: sin conexión, anotar o cobrar falla", () => {
  const { context } = loadWorker();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(context.strategyFor(get("/", { method, mode: "navigate" }), ORIGIN), "ignore");
    assert.equal(context.strategyFor(get("/_next/static/a.js", { method }), ORIGIN), "ignore");
  }
});

test("guarda solo la interfaz: archivos estáticos, íconos, fuentes, manifiesto y páginas", () => {
  const { context } = loadWorker();
  assert.equal(context.strategyFor(get("/_next/static/chunks/app.js"), ORIGIN), "static");
  assert.equal(context.strategyFor(get("/icons/icon-192.png"), ORIGIN), "static");
  assert.equal(
    context.strategyFor(get("/fonts/nunito-latin-800-normal.woff2"), ORIGIN),
    "static",
  );
  assert.equal(context.strategyFor(get("/voz/fiado/manifest.json"), ORIGIN), "static");
  assert.equal(context.strategyFor(get("/voz/fiado/n-85.mp3"), ORIGIN), "static");
  assert.equal(context.strategyFor(get("/manifest.webmanifest"), ORIGIN), "static");
  assert.equal(context.strategyFor(get("/", { mode: "navigate" }), ORIGIN), "page");
  assert.equal(context.strategyFor(get("/clientes/", { mode: "navigate" }), ORIGIN), "page");
  assert.equal(context.strategyFor(get("/datos.json"), ORIGIN), "ignore");
});

test("fuera de las fuentes, nada nuevo entra a la caché", () => {
  const { context } = loadWorker();
  for (const path of ["/fiado-og-1200x630.png", "/fuentes/otra.woff2", "/fonts", "/logos/fiado.svg"]) {
    assert.equal(context.strategyFor(get(path), ORIGIN), "ignore", path);
  }
});

test("una petición a la API no recibe respondWith", () => {
  const { listeners } = loadWorker();
  let responded = false;
  listeners.fetch({ request: get("/api/customers"), respondWith: () => void (responded = true) });
  assert.equal(responded, false);
});

test("sin conexión, una página se sirve desde la interfaz guardada", async () => {
  const { listeners } = loadWorker();
  await new Promise((resolve) => listeners.install({ waitUntil: (work) => work.then(resolve) }));

  let response;
  listeners.fetch({
    request: get("/clientes/", { mode: "navigate" }),
    respondWith: (work) => void (response = work),
  });

  assert.deepEqual(await response, { ok: true, shell: "/" });
});

test("al instalarse precarga el manifiesto de la Voz de Fiado y sus audios", async () => {
  const { context, listeners, stored } = loadWorker();
  const manifest = { clips: { recibiste: { file: "recibiste.mp3" }, mal: { file: "../fuera.mp3" } } };
  context.fetch = async (url) => {
    assert.equal(url, "/voz/fiado/manifest.json");
    const response = { ok: true, json: async () => manifest, clone: () => response };
    return response;
  };
  await new Promise((resolve) => listeners.install({ waitUntil: (work) => work.then(resolve) }));

  assert.ok(stored.has("/voz/fiado/manifest.json"));
  assert.ok(stored.has("/voz/fiado/recibiste.mp3"));
  assert.ok(![...stored.keys()].some((key) => key.includes("fuera")));
});

test("sin audios de la Voz de Fiado, la instalación sigue y no guarda nada de /voz/", async () => {
  for (const fetch of [
    async () => ({ ok: false }),
    async () => {
      const page = { ok: true, json: async () => JSON.parse("<!doctype html>"), clone: () => page };
      return page;
    },
  ]) {
    const { context, listeners, stored } = loadWorker();
    context.fetch = fetch;
    await new Promise((resolve) => listeners.install({ waitUntil: (work) => work.then(resolve) }));
    assert.ok(stored.has("/"));
    assert.ok(![...stored.keys()].some((key) => key.startsWith("/voz/")));
  }
});

test("al activarse borra las cachés de compilaciones anteriores y respeta las ajenas", async () => {
  const { context, listeners } = loadWorker();
  await new Promise((resolve) => listeners.activate({ waitUntil: (work) => work.then(resolve) }));

  assert.deepEqual(context.deleted, ["fiado-ui-vieja"]);
});
