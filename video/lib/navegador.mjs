// Navegador de las tomas: ventana visible del tamaño de un teléfono, cursor a la
// vista y movimientos con pausas de persona. Candados:
// - ninguna solicitud de cobro sale al celular de nadie (se corta en el navegador);
// - la contraseña se lee de un archivo fuera del repositorio y nunca se imprime;
// - la grabación empieza después de entrar: la pantalla de entrar no se graba.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ARCHIVO_CUENTAS, REPO, SITIO, TELEFONO, TOMAS } from "./rutas.mjs";

const require = createRequire(path.join(REPO, "e2e", "package.json"));
/** Playwright es el de e2e/: una sola versión en el repositorio. */
export const { chromium } = require("playwright");

let raton = { x: 195, y: 500 };

export const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function contrasena(correo) {
  if (!existsSync(ARCHIVO_CUENTAS)) throw new Error("No existe el archivo de cuentas fuera del repositorio.");
  for (const linea of readFileSync(ARCHIVO_CUENTAS, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(\S+)\s*$/.exec(linea);
    if (match && match[1] === correo) return match[2];
  }
  throw new Error(`El archivo de cuentas no tiene la cuenta ${correo}.`);
}

export async function abrirNavegador({ headless = false } = {}) {
  return chromium.launch({
    headless,
    args: [
      // La página sigue «visible» aunque otra ventana la tape (la pausa de pago).
      "--disable-features=CalculateNativeWinOcclusion",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--autoplay-policy=no-user-gesture-required",
      "--hide-scrollbars",
    ],
  });
}

const CURSOR = () => {
  if (window.top !== window) return;
  const poner = () => {
    if (document.getElementById("video-capa")) return;
    const estilo = document.createElement("style");
    estilo.textContent = `
      #video-capa{position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;
        border:0;background:transparent;overflow:hidden;pointer-events:none;z-index:2147483647}
      #video-capa::backdrop{display:none}
      #video-cursor{position:fixed;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;
        background:rgba(210,68,13,.28);border:2px solid rgba(210,68,13,.9);pointer-events:none;
        transform:translate(-100px,-100px);transition:width .12s,height .12s,margin .12s,background .12s}
      #video-cursor.toque{width:20px;height:20px;margin:-10px 0 0 -10px;background:rgba(210,68,13,.6)}
      .video-onda{position:fixed;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;
        border:3px solid rgba(210,68,13,.75);pointer-events:none;animation:video-onda .55s ease-out forwards}
      @keyframes video-onda{to{transform:scale(2.6);opacity:0}}`;
    // La capa vive en la capa superior del navegador: así el cursor se ve también sobre las hojas.
    const capa = document.createElement("div");
    capa.id = "video-capa";
    capa.setAttribute("aria-hidden", "true");
    capa.setAttribute("popover", "manual");
    const punto = document.createElement("div");
    punto.id = "video-cursor";
    capa.append(punto);
    document.documentElement.append(estilo, capa);
    let arriba = -1;
    const subir = () => {
      const abiertas = document.querySelectorAll("dialog[open]").length;
      if (abiertas === arriba && capa.matches(":popover-open")) return;
      arriba = abiertas;
      try {
        if (capa.matches(":popover-open")) capa.hidePopover();
        capa.showPopover();
      } catch {
        // Sin capa superior, el cursor queda debajo de las hojas: no es grave.
      }
    };
    subir();
    new MutationObserver(subir).observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["open"],
    });
    const ultimo = sessionStorage.getItem("video-cursor");
    if (ultimo) punto.style.transform = `translate(${ultimo})`;
    addEventListener("mousemove", (e) => {
      const donde = `${e.clientX}px,${e.clientY}px`;
      punto.style.transform = `translate(${donde})`;
      sessionStorage.setItem("video-cursor", donde);
    }, true);
    addEventListener("mousedown", (e) => {
      punto.classList.add("toque");
      const onda = document.createElement("div");
      onda.className = "video-onda";
      onda.style.left = `${e.clientX}px`;
      onda.style.top = `${e.clientY}px`;
      capa.append(onda);
      setTimeout(() => onda.remove(), 600);
    }, true);
    addEventListener("mouseup", () => punto.classList.remove("toque"), true);
  };
  if (document.documentElement) poner();
  document.addEventListener("DOMContentLoaded", poner);
};

/** Un teléfono aparte, sin sesión. */
export async function telefono(browser, { cursor = true } = {}) {
  const context = await browser.newContext({
    baseURL: SITIO,
    viewport: { width: TELEFONO.width, height: TELEFONO.height },
    deviceScaleFactor: TELEFONO.deviceScaleFactor,
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    colorScheme: "light",
    // Con un service worker en medio, el candado de abajo no vería las peticiones.
    serviceWorkers: "block",
  });
  // Candado: ningún cobro sale al celular de nadie, aunque una toma se equivoque de botón.
  await context.route(/\/(api|public)\/.*(charges|payday\/push)$/, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const alCelular =
      request.method() === "POST" &&
      (pathname.endsWith("/payday/push") || /"channel"\s*:\s*"PUSH"/.test(request.postData() ?? ""));
    if (alCelular) return route.abort("blockedbyclient");
    return route.continue();
  });
  if (cursor) await context.addInitScript(CURSOR);
  return context;
}

/** Entra por la pantalla de entrar. Nada se graba todavía. */
export async function entrar(browser, correo) {
  const clave = contrasena(correo);
  const context = await telefono(browser);
  const page = await context.newPage();
  await page.goto("/entrar/");
  await page.getByLabel("Correo").fill(correo);
  try {
    await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  } catch {
    // El error de Playwright trae lo que se iba a escribir: no se deja pasar.
    throw new Error(`No se pudo escribir la contraseña de ${correo}.`);
  }
  const yo = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me" && r.ok(), { timeout: 45_000 });
  await page.locator('form button[type="submit"]').click();
  const me = await (await yo).json();
  await page.getByRole("heading", { name: "Libreta" }).waitFor({ timeout: 45_000 });
  return { context, page, me };
}

/**
 * Graba lo que pase dentro de `escena`. La página ya no está en la pantalla de entrar.
 *
 * Los cuadros salen del navegador como JPEG con su hora exacta y ffmpeg los une a
 * 30 cuadros por segundo: así la toma no pasa por la compresión del video de
 * Playwright y cada marca de tiempo cae en el cuadro que le toca. El navegador
 * entrega los cuadros a tamaño de pantalla (390 × 844), que es justo el tamaño
 * del teléfono en el lienzo de 1080p.
 */
export async function grabar(page, nombre, escena) {
  if (new URL(page.url()).pathname.startsWith("/entrar")) {
    throw new Error("La pantalla de entrar no se graba.");
  }
  const carpeta = path.join(TOMAS, nombre);
  rmSync(carpeta, { recursive: true, force: true });
  mkdirSync(carpeta, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const cuadros = [];
  cdp.on("Page.screencastFrame", (cuadro) => {
    const archivo = `${String(cuadros.length + 1).padStart(6, "0")}.jpg`;
    writeFileSync(path.join(carpeta, archivo), Buffer.from(cuadro.data, "base64"));
    cuadros.push({ archivo, t: cuadro.metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId: cuadro.sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 95,
    maxWidth: TELEFONO.width,
    maxHeight: TELEFONO.height,
    everyNthFrame: 1,
  });
  // El primer cuadro llega al primer repintado: se provoca uno.
  await page.mouse.move(raton.x, raton.y + 1);
  for (let i = 0; i < 40 && cuadros.length === 0; i += 1) await espera(50);
  if (cuadros.length === 0) throw new Error("El navegador no entregó cuadros.");
  const inicio = cuadros[0].t;
  const marcas = {};
  /** Guarda el segundo de la toma en que pasa algo (por ejemplo, «Pagado»). */
  const marcar = (clave) => {
    marcas[clave] = Number((Date.now() / 1000 - inicio).toFixed(3));
  };
  let fin;
  try {
    await escena(marcar);
  } finally {
    fin = Date.now() / 1000;
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  marcas.fin = Number((fin - inicio).toFixed(3));
  const archivo = path.join(TOMAS, `${nombre}.mp4`);
  await unir(carpeta, cuadros, inicio, fin, archivo);
  rmSync(carpeta, { recursive: true, force: true });
  return { archivo, marcas };
}

/**
 * Une los cuadros a 30 por segundo exactos: en cada instante va el último cuadro
 * que el navegador había entregado. Así la duración de la toma es la real.
 */
async function unir(carpeta, cuadros, inicio, fin, archivo) {
  const ffmpeg = spawn(
    "ffmpeg",
    ["-v", "error", "-y", "-f", "image2pipe", "-framerate", "30", "-c:v", "mjpeg", "-i", "-",
      "-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "12", "-an", archivo],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let errores = "";
  ffmpeg.stderr.on("data", (trozo) => (errores += trozo));
  const cerrado = new Promise((resolve) => ffmpeg.on("close", resolve));
  const total = Math.max(1, Math.round((fin - inicio) * 30));
  let indice = 0;
  let datos = readFileSync(path.join(carpeta, cuadros[0].archivo));
  for (let k = 0; k < total; k += 1) {
    const t = inicio + k / 30;
    let cambio = false;
    while (indice + 1 < cuadros.length && cuadros[indice + 1].t <= t) {
      indice += 1;
      cambio = true;
    }
    if (cambio) datos = readFileSync(path.join(carpeta, cuadros[indice].archivo));
    if (!ffmpeg.stdin.write(datos)) await new Promise((resolve) => ffmpeg.stdin.once("drain", resolve));
  }
  ffmpeg.stdin.end();
  if ((await cerrado) !== 0) throw new Error(`ffmpeg no pudo unir la toma: ${errores}`);
}

// --- Movimientos de persona -------------------------------------------------------

export async function moverA(page, x, y) {
  const distancia = Math.hypot(x - raton.x, y - raton.y);
  const pasos = Math.max(12, Math.round(distancia / 9));
  // Aceleración suave: el cursor arranca y frena, no salta.
  for (let i = 1; i <= pasos; i += 1) {
    const t = i / pasos;
    const suave = t * t * (3 - 2 * t);
    await page.mouse.move(raton.x + (x - raton.x) * suave, raton.y + (y - raton.y) * suave);
    await espera(14);
  }
  raton = { x, y };
}

/** Si el elemento quedó fuera o bajo las barras fijas, lo trae al centro con desplazamiento suave. */
export async function aLaVista(locator) {
  const fuera = await locator.evaluate((el) => {
    const caja = el.getBoundingClientRect();
    const centro = caja.top + caja.height / 2;
    if (el.closest("dialog") || getComputedStyle(el).position === "fixed") return false;
    let padre = el.parentElement;
    while (padre) {
      if (getComputedStyle(padre).position === "fixed") return false;
      padre = padre.parentElement;
    }
    if (centro > 90 && centro < innerHeight - 210) return false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  });
  await espera(fuera ? 900 : 150);
}

/** Lleva el cursor al elemento, duda un instante y toca. */
export async function tocar(page, locator, { antes = 350, despues = 700 } = {}) {
  await aLaVista(locator);
  const caja = await locator.boundingBox();
  if (!caja) throw new Error("El elemento no está en pantalla.");
  await moverA(page, caja.x + caja.width / 2, caja.y + caja.height / 2);
  await espera(antes);
  await page.mouse.down();
  await espera(90);
  await page.mouse.up();
  await espera(despues);
}

/** Desplaza poco a poco, como un dedo. `pixeles` negativo sube. */
export async function desplazar(page, pixeles, { ms = 1800 } = {}) {
  const pasos = Math.max(1, Math.round(ms / 16));
  let hecho = 0;
  for (let i = 1; i <= pasos; i += 1) {
    const t = i / pasos;
    const meta = pixeles * (t * t * (3 - 2 * t));
    await page.mouse.wheel(0, meta - hecho);
    hecho = meta;
    await espera(16);
  }
}

/** Escribe letra por letra. */
export async function escribir(page, locator, texto) {
  await tocar(page, locator, { despues: 250 });
  await locator.pressSequentially(texto, { delay: 85 });
  await espera(400);
}

/** Toca el teclado de montos: «0.01» es cero, centavos, cero, uno. */
export async function teclear(page, donde, monto) {
  const teclado = donde.getByRole("group", { name: "Teclado de montos" });
  for (const tecla of monto) {
    const nombre = tecla === "." ? "Escribir centavos" : tecla;
    await tocar(page, teclado.getByRole("button", { name: nombre, exact: true }), { antes: 180, despues: 320 });
  }
}
