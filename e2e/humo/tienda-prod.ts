/**
 * Apoyos de la prueba de humo contra la tienda desplegada. Todo pasa por la
 * pantalla, como lo haría una persona: no hay simulador ni API de pruebas.
 *
 * Dos candados valen para todo lo que corre aquí:
 * - ningún cobro sale al celular de nadie: una petición de cobro con canal
 *   «PUSH» se corta antes de salir del navegador;
 * - las contraseñas se leen de un archivo fuera del repositorio y nunca se
 *   escriben en un mensaje, un registro o una captura.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { Bitacora } from "./registro";

export const SITIO = (process.env.FIADO_PROD_URL ?? "https://d13kt09jtd9l2z.cloudfront.net").replace(/\/$/, "");
export const CUENTA_HUMO = "prueba-humo@fiado.example";
export const CUENTA_DUENA = "duena@jurado.fiado.example";
export const CUENTA_EMPLEADO = "empleado@jurado.fiado.example";

/** Cuánto se espera a que la persona pague con su banco. */
export const ESPERA_PAGO_MS = 5 * 60_000;

const VENTANA = {
  baseURL: SITIO,
  viewport: { width: 375, height: 812 },
  deviceScaleFactor: 2,
  locale: "es-MX",
  timezoneId: "America/Mexico_City",
  // Con un service worker en medio, el candado de abajo no vería las peticiones.
  serviceWorkers: "block",
} as const;

function archivoDeCuentas(): string {
  return (
    process.env.FIADO_CUENTAS ?? path.resolve(__dirname, "..", "..", "..", "fiado-secretos", "cuentas.txt")
  );
}

function contrasena(correo: string): string {
  const archivo = archivoDeCuentas();
  if (!existsSync(archivo)) {
    throw new Error(`No existe ${archivo}. Corre primero: npm run cuentas:prod -- --user-pool-id <id>`);
  }
  for (const linea of readFileSync(archivo, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(\S+)\s*$/.exec(linea);
    if (match && match[1] === correo) return match[2];
  }
  throw new Error(`${archivo} no tiene la cuenta ${correo}. Corre: npm run cuentas:prod`);
}

/** Pesos con dos decimales, como los escribe la aplicación. */
export function pesos(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Un navegador aparte, del tamaño de un teléfono. Sin sesión hasta que alguien entre. */
export async function telefono(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ ...VENTANA });
  // Candado: ningún cobro sale al celular de nadie, aunque la prueba se equivoque de botón.
  await context.route(/\/(api|public)\/charges$/, async (route) => {
    const request = route.request();
    if (request.method() === "POST" && /"channel"\s*:\s*"PUSH"/.test(request.postData() ?? "")) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  return context;
}

export interface Sesion {
  readonly context: BrowserContext;
  readonly page: Page;
  /** Lo que respondió /api/me al entrar. */
  readonly me: { user: { role: string }; store: Record<string, unknown> & { name: string } };
}

/** Entra con correo y contraseña por la pantalla de entrar. */
export async function entrar(browser: Browser, correo: string): Promise<Sesion> {
  const clave = contrasena(correo);
  const context = await telefono(browser);
  const page = await context.newPage();
  await page.goto("/entrar/");
  await page.getByLabel("Correo").fill(correo);
  try {
    await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  } catch {
    // El error de Playwright trae lo que se iba a escribir: no se deja pasar.
    throw new Error(`No se pudo escribir la contraseña de ${correo} en la pantalla de entrar.`);
  }
  const yo = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/me" && response.ok(),
    { timeout: 45_000 },
  );
  yo.catch(() => undefined);
  await page.locator('form button[type="submit"]').click();
  const libreta = page.getByRole("heading", { name: "Libreta" });
  const alerta = page.locator("form").getByRole("alert");
  await expect
    .poll(async () => (await libreta.count()) > 0 || (await alerta.count()) > 0, { timeout: 45_000 })
    .toBe(true);
  if ((await libreta.count()) === 0) {
    throw new Error(`No se pudo entrar como ${correo}: ${(await alerta.first().innerText()).trim()}`);
  }
  const me = (await (await yo).json()) as Sesion["me"];
  return { context, page, me };
}

export interface CuentaCliente {
  readonly customer: {
    id: string;
    name: string;
    balanceCents: number;
    availableCents: number;
    reservedCents: number;
    creditLimitCents?: number | null;
    phone?: string;
    phoneMasked: string;
  };
  readonly debts: { id: string; concept: string; status: string; remainingCents: number }[];
  readonly pendingCharges: { id: string; channel: string; amountCents: number; kind: string }[];
}

export interface Comprobante {
  id: string;
  folio: string;
  amountCents: number;
  issuedAt: number;
  paidAt: number;
  kind: string;
  shareToken?: string | null;
}

const RUTA_CUENTA = /^\/api\/customers\/[^/]+\/debts$/;
const RUTA_COMPROBANTES = /^\/api\/customers\/[^/]+\/receipts$/;

/**
 * Abre la cuenta de un cliente y devuelve lo que respondió la API al pintarla.
 * La respuesta se espera ya con la página nueva en camino: así no se confunde
 * con una consulta igual de la pantalla que se deja.
 */
export async function abrirCliente(page: Page, id: string): Promise<CuentaCliente> {
  await page.goto(`/cliente/?id=${encodeURIComponent(id)}`, { waitUntil: "commit" });
  const respuesta = page.waitForResponse(
    (response) => RUTA_CUENTA.test(new URL(response.url()).pathname) && response.ok(),
  );
  const cuenta = (await (await respuesta).json()) as CuentaCliente;
  await expect(page.getByRole("heading", { name: cuenta.customer.name, level: 2 })).toBeVisible();
  return cuenta;
}

/** Los comprobantes de un cliente, del más nuevo al más viejo, leídos con la sesión de la página. */
export async function comprobantesDe(page: Page, id: string): Promise<Comprobante[]> {
  await page.goto(`/cliente/?id=${encodeURIComponent(id)}`, { waitUntil: "commit" });
  const respuesta = page.waitForResponse(
    (response) => RUTA_COMPROBANTES.test(new URL(response.url()).pathname) && response.ok(),
  );
  return ((await (await respuesta).json()) as { receipts: Comprobante[] }).receipts;
}

/** Busca a un cliente en la libreta por su nombre. Devuelve su id, o null si no está. */
export async function buscarEnLibreta(page: Page, nombre: string): Promise<string | null> {
  await page.goto("/", { waitUntil: "commit" });
  const respuesta = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/customers" && response.ok(),
  );
  const { customers } = (await (await respuesta).json()) as { customers: { id: string; name: string }[] };
  return customers.find((customer) => customer.name === nombre)?.id ?? null;
}

/** Toca el teclado de montos: «0.01» es cero, centavos, cero, uno. */
export async function teclear(donde: Locator | Page, monto: string): Promise<void> {
  const teclado = donde.getByRole("group", { name: "Teclado de montos" });
  for (const tecla of monto) {
    await teclado
      .getByRole("button", { name: tecla === "." ? "Escribir centavos" : tecla, exact: true })
      .click();
  }
}

/** Anota un fiado desde la cuenta del cliente, con el concepto escrito en «Otro». */
export async function anotarFiado(page: Page, monto: string, concepto: string): Promise<void> {
  await page.getByRole("button", { name: /^Anotar fiado/ }).click();
  const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
  await teclear(hoja, monto);
  await hoja.getByRole("button", { name: "Otro", exact: true }).click();
  await hoja.getByRole("textbox", { name: "¿Qué se lleva?" }).fill(concepto);
  const cents = Math.round(Number(monto) * 100);
  await hoja.getByRole("button", { name: `Anotar ${pesos(cents)} de ${concepto}` }).click();
  await expect(hoja).toBeHidden({ timeout: 20_000 });
}

/**
 * Desde la hoja «Cobrar a …» ya abierta: cobra con código y espera la pantalla
 * del cobro. Nunca toca «Mandar el cobro a su celular».
 */
export async function cobrarConCodigo(page: Page): Promise<void> {
  const hoja = page.getByRole("dialog", { name: /^Cobrar a / });
  await hoja.getByRole("button", { name: /^Cobrar \$[\d,.]+ con código$/ }).click();
  await expect(page).toHaveURL(/\/cobro\/\?id=/, { timeout: 30_000 });
}

/**
 * El código ya está en pantalla: lo captura, lo pone en grande, avisa en la
 * terminal y espera a que la pantalla diga «Pagado» sola, sin tocar nada.
 * Devuelve los segundos entre el código visible y «Pagado».
 */
export async function esperarPago(
  page: Page,
  bitacora: Bitacora,
  monto: string,
  aQuien: string,
): Promise<number> {
  const codigo = page.getByRole("img", { name: "Código QR para pagar con CoDi" });
  await expect(codigo).toBeVisible({ timeout: 45_000 });
  const visto = Date.now();
  await bitacora.captura(page, "codigo");
  await page.evaluate(
    ([texto]) => {
      const original = document.querySelector('svg[aria-label="Código QR para pagar con CoDi"]');
      if (!original) return;
      const capa = document.createElement("div");
      capa.id = "humo-codigo";
      capa.setAttribute("aria-hidden", "true");
      capa.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:#fff;color:#000;display:flex;" +
        "flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:8px;" +
        "font:800 22px system-ui;text-align:center;pointer-events:none";
      const copia = original.cloneNode(true) as SVGElement;
      copia.removeAttribute("role");
      copia.removeAttribute("aria-label");
      copia.style.cssText = "width:min(96vw,70vh);height:min(96vw,70vh);background:#fff";
      const letrero = document.createElement("p");
      letrero.textContent = texto;
      capa.append(letrero, copia);
      document.body.append(capa);
    },
    [`Escanea y paga ${monto}`],
  );
  const minutos = ESPERA_PAGO_MS / 60_000;
  console.log(
    [
      "",
      "════════════════════════════════════════════════════════════",
      `  PAUSA DE PAGO · ${aQuien}`,
      `  Escanea el QR y paga ${monto}`,
      `  El código está en grande en la ventana del navegador.`,
      `  Espero hasta ${minutos} minutos a que la pantalla diga «Pagado» sola.`,
      "════════════════════════════════════════════════════════════",
      "",
    ].join("\n"),
  );
  const quitar = () =>
    page.evaluate(() => document.getElementById("humo-codigo")?.remove()).catch(() => undefined);
  try {
    await expect(page.getByRole("heading", { name: "Pagado" })).toBeVisible({ timeout: ESPERA_PAGO_MS });
  } catch {
    await quitar();
    const cerrado = await page.getByRole("heading", { name: /El cobro (venció|se canceló)/ }).count();
    throw new Error(
      `La pantalla no pasó a «Pagado» en ${minutos} minutos (${aQuien}, ${monto}). ` +
        (cerrado ? "El cobro venció o se canceló." : "El cobro sigue esperando el pago."),
    );
  }
  const segundos = Math.round((Date.now() - visto) / 1000);
  await quitar();
  await bitacora.captura(page, "pagado");
  console.log(`   Pagado. Pasaron ${segundos} s desde que el código estuvo en pantalla.`);
  return segundos;
}

/** Lo que tardó Fiado en registrar el pago desde que el banco lo dio por hecho. */
export function demoraDelAviso(comprobante: Pick<Comprobante, "issuedAt" | "paidAt">): string {
  const segundos = comprobante.issuedAt - comprobante.paidAt;
  return Number.isFinite(segundos)
    ? `${segundos} s entre la hora del pago que reporta pey y su registro en Fiado (el aviso)`
    : "sin dato de la hora del pago";
}
