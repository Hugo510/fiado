// Service worker de Fiado. Guarda SOLO la interfaz.
//
// Reglas, en este orden:
//   1. Nada que no sea GET se toca: anotar un fiado o crear un cobro siempre va
//      a la red y falla sin conexión. No hay cola ni reintento en segundo plano.
//   2. Nada de otro origen se toca. La API vive en otro dominio.
//   3. Del mismo origen, nunca se guardan /api/, /public/, /webhooks/ ni /config.json.
//      Mi cuenta y los comprobantes se consultan siempre en vivo.
//   4. Los archivos de /_next/static/ llevan hash en el nombre: primero caché.
//      Igual los íconos (/icons/) y las fuentes de la marca (/fonts/).
//   5. Las páginas van primero a la red; sin conexión se sirve la copia guardada.
//
// La versión llega en la URL de registro (/sw.js?v=<compilación>), de modo que
// cada despliegue estrena caché y borra la anterior.

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const CACHE = `fiado-ui-${VERSION}`;
const CACHE_PREFIX = "fiado-ui-";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];
const NEVER_CACHE = ["/api/", "/public/", "/webhooks/", "/config.json", "/sw.js"];

/**
 * Decide qué hacer con una petición: "ignore" (la red, sin intervenir),
 * "static" (primero caché) o "page" (primero red, con copia de respaldo).
 */
function strategyFor(request, origin) {
  if (request.method !== "GET") return "ignore";
  const url = new URL(request.url);
  if (url.origin !== origin) return "ignore";
  if (NEVER_CACHE.some((path) => url.pathname === path || url.pathname.startsWith(path))) {
    return "ignore";
  }
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/fonts/")
  ) {
    return "static";
  }
  if (request.mode === "navigate") return "page";
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.ico") return "static";
  return "ignore";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function fromCacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function fromNetworkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = (await cache.match(request)) || (await cache.match("/"));
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const strategy = strategyFor(event.request, self.location.origin);
  if (strategy === "static") event.respondWith(fromCacheFirst(event.request));
  else if (strategy === "page") event.respondWith(fromNetworkFirst(event.request));
  // "ignore": sin respondWith, el navegador va a la red como si no hubiera service worker.
});
