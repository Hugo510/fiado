// Tomas del video de entrega, sobre la tienda real («Tienda El Girasol»).
//
//   node video/tomas.mjs 1 2 6        graba esas escenas
//   node video/tomas.mjs todas        graba todas, en orden (la 4 se detiene para el pago)
//   node video/tomas.mjs limpiar      deja la tienda como estaba (quita el límite de la escena 9)
//
// Cada escena deja video/salida/tomas/escena-NN.mp4 y sus marcas de tiempo en
// tomas/marcas.json. Reglas: nada destructivo, solo cobros de $0.01, ninguna
// solicitud al celular (candado en lib/navegador.mjs) y la pantalla de entrar
// nunca se graba.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  aLaVista,
  abrirNavegador,
  desplazar,
  entrar,
  escribir,
  espera,
  grabar,
  moverA,
  teclear,
  telefono,
  tocar,
} from "./lib/navegador.mjs";
import { CUENTA_DUENA, CUENTA_EMPLEADO, TOMAS } from "./lib/rutas.mjs";

/** Cliente de ejemplo al corriente: se le anota y se le cobra el centavo. */
const CLIENTE_PAGO = "Paty Ochoa";
/** Cliente de ejemplo al corriente: se le pone y se le quita el límite. */
const CLIENTE_LIMITE = "Memo Arellano";
const CLIENTE_HOY = "Chela Robles";
const ESPERA_PAGO_MS = 10 * 60_000;

const ARCHIVO_MARCAS = path.join(TOMAS, "marcas.json");
const ARCHIVO_DATOS = path.join(TOMAS, "datos.json");
const leer = (archivo) => (existsSync(archivo) ? JSON.parse(readFileSync(archivo, "utf8")) : {});
function guardar(archivo, clave, valor) {
  mkdirSync(TOMAS, { recursive: true });
  writeFileSync(archivo, `${JSON.stringify({ ...leer(archivo), [clave]: valor }, null, 2)}\n`);
}

let browser;
const sesiones = {};
async function sesion(correo) {
  sesiones[correo] ??= await entrar(browser, correo);
  return sesiones[correo].page;
}

async function clientes(page) {
  // Sin peticiones en vuelo de la pantalla anterior: la respuesta que se lee es la de esta carga.
  await page.waitForLoadState("networkidle");
  for (let intento = 0; ; intento += 1) {
    try {
      const respuesta = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/customers" && r.ok());
      await page.goto("/", { waitUntil: "commit" });
      const { customers } = await (await respuesta).json();
      await page.getByRole("heading", { name: "Todos los clientes" }).waitFor();
      await page.waitForLoadState("networkidle");
      return customers;
    } catch (error) {
      if (intento >= 2) throw error;
    }
  }
}

async function idDe(page, nombre) {
  const cliente = (await clientes(page)).find((c) => c.name === nombre);
  if (!cliente) throw new Error(`La libreta no tiene a ${nombre}.`);
  return cliente;
}

const fila = (page, nombre) => page.getByRole("link", { name: new RegExp(`^${nombre}`) }).first();

async function toma(numero, page, escena) {
  const nombre = `escena-${String(numero).padStart(2, "0")}`;
  const { archivo, marcas } = await grabar(page, nombre, escena);
  guardar(ARCHIVO_MARCAS, nombre, marcas);
  console.log(`   ${nombre}: ${marcas.fin.toFixed(1)} s → ${path.relative(process.cwd(), archivo)}`);
}

const ESCENAS = {
  // 1) Inicio público, sin sesión, con desplazamiento lento.
  async 1() {
    const context = await telefono(browser);
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForLoadState("networkidle");
    await toma(1, page, async () => {
      await moverA(page, 200, 520);
      await espera(2200);
      await desplazar(page, 560, { ms: 4200 });
      await espera(1200);
      await desplazar(page, 620, { ms: 4200 });
      await espera(1500);
    });
    await context.close();
  },

  // 2) La libreta de El Girasol.
  async 2() {
    const page = await sesion(CUENTA_DUENA);
    await clientes(page);
    await toma(2, page, async () => {
      await moverA(page, 230, 300);
      await espera(1900);
      await desplazar(page, 520, { ms: 3000 });
      await espera(1300);
      await desplazar(page, 420, { ms: 2400 });
      await espera(1300);
      await desplazar(page, -940, { ms: 2000 });
      await espera(600);
    });
  },

  // 3) Anotar $0.01 a un cliente de ejemplo, con el teclado de centavos.
  async 3() {
    const page = await sesion(CUENTA_DUENA);
    const cliente = await idDe(page, CLIENTE_PAGO);
    if (cliente.balanceCents !== 0) {
      throw new Error(`${CLIENTE_PAGO} ya debe algo: la escena 3 espera que esté al corriente.`);
    }
    // La toma empieza ya en la cuenta del cliente: la narración de esta escena es corta.
    await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
    await page.getByRole("heading", { name: CLIENTE_PAGO, level: 2 }).waitFor();
    await page.waitForLoadState("networkidle");
    await toma(3, page, async () => {
      await espera(700);
      await tocar(page, page.getByRole("button", { name: /^Anotar fiado/ }), { antes: 250, despues: 900 });
      const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
      await teclear(page, hoja, "0.01");
      await espera(500);
      await tocar(page, hoja.getByRole("button", { name: "Pan", exact: true }), { despues: 900 });
      await tocar(page, hoja.getByRole("button", { name: /^Anotar \$0\.01/ }), { despues: 300 });
      await hoja.waitFor({ state: "hidden", timeout: 20_000 });
      await espera(2400);
    });
  },

  // 4) Cobrar con código → PAUSA para el pago real → «Pagado» solo → comprobante.
  async 4() {
    const page = await sesion(CUENTA_DUENA);
    const cliente = await idDe(page, CLIENTE_PAGO);
    if (cliente.availableCents !== 1) {
      throw new Error(`${CLIENTE_PAGO} debe ${cliente.availableCents} centavos por cobrar; la escena 4 espera exactamente 1.`);
    }
    await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
    await page.getByRole("heading", { name: CLIENTE_PAGO, level: 2 }).waitFor();
    await page.waitForLoadState("networkidle");
    const comprobante = page.waitForResponse(
      (r) => /^\/api\/receipts\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok(),
      { timeout: ESPERA_PAGO_MS + 120_000 },
    );
    await toma(4, page, async (marcar) => {
      await espera(900);
      await tocar(page, page.getByRole("button", { name: "Cobrar todo: $0.01" }), { despues: 1200 });
      const hoja = page.getByRole("dialog", { name: /^Cobrar a / });
      await tocar(page, hoja.getByRole("button", { name: "Cobrar $0.01 con código" }), { despues: 300 });
      await page.waitForURL(/\/cobro\/\?id=/, { timeout: 30_000 });
      await page.getByRole("img", { name: "Código QR para pagar con CoDi" }).waitFor({ timeout: 45_000 });
      marcar("codigo");
      // El cursor se aparta para no tapar el código.
      await moverA(page, 350, 780);
      console.log(
        [
          "",
          "════════════════════════════════════════════════════════════",
          "  PAUSA DE PAGO",
          "  Escanea el código de la ventana del teléfono y paga $0.01.",
          `  Espero hasta ${ESPERA_PAGO_MS / 60_000} minutos a que diga «Pagado» sola.`,
          "════════════════════════════════════════════════════════════",
          "",
        ].join("\n"),
      );
      await page.getByRole("heading", { name: "Pagado" }).waitFor({ timeout: ESPERA_PAGO_MS });
      marcar("pagado");
      guardar(ARCHIVO_DATOS, "pagadoEn", new Date().toISOString());
      console.log("   «Pagado» en pantalla.");
      await espera(4200);
      await tocar(page, page.getByRole("link", { name: "Ver el comprobante" }), { despues: 500 });
      marcar("comprobante");
      await page.getByRole("article", { name: /^Comprobante / }).waitFor({ timeout: 30_000 });
      await espera(2200);
      await desplazar(page, 380, { ms: 2600 });
      await espera(2400);
    });
    const { receipt } = await (await comprobante).json();
    guardar(ARCHIVO_DATOS, "comprobante", { id: receipt.id, folio: receipt.folio, shareToken: receipt.shareToken });
  },

  // 5) El comprobante, abierto sin sesión: «Válido».
  async 5() {
    const { comprobante } = leer(ARCHIVO_DATOS);
    if (!comprobante?.shareToken) throw new Error("Falta el comprobante de la escena 4.");
    const context = await telefono(browser);
    const page = await context.newPage();
    await page.goto(`/comprobante/#r=${comprobante.shareToken}`, { waitUntil: "commit" });
    await toma(5, page, async (marcar) => {
      await page.getByText("Válido. Este pago sí se recibió.").waitFor({ timeout: 30_000 });
      marcar("valido");
      await moverA(page, 300, 620);
      await espera(3200);
      await desplazar(page, 360, { ms: 2800 });
      await espera(2600);
    });
    await context.close();
  },

  // 6) Hoy cobran: «Mandar el cobro» de Chela → aviso de cliente de ejemplo. No sale nada.
  async 6() {
    const page = await sesion(CUENTA_DUENA);
    await clientes(page);
    const hoy = page.getByRole("region", { name: "Hoy cobran" });
    const boton = hoy.getByRole("button", { name: new RegExp(`^${CLIENTE_HOY}`) });
    if ((await boton.count()) === 0) throw new Error(`${CLIENTE_HOY} no está hoy en «Hoy cobran».`);
    await toma(6, page, async (marcar) => {
      await espera(1000);
      await aLaVista(hoy);
      await desplazar(page, 260, { ms: 1800 });
      await espera(900);
      await tocar(page, boton, { despues: 1500 });
      const hoja = page.getByRole("dialog");
      await tocar(page, hoja.getByRole("button", { name: /^Mandar el cobro/ }), { despues: 600 });
      await hoja.getByText(/Es un cliente de ejemplo con número ficticio/).waitFor({ timeout: 15_000 });
      marcar("aviso");
      await espera(4200);
      await tocar(page, hoja.getByRole("button", { name: "Regresar" }), { despues: 1200 });
    });
    await page.keyboard.press("Escape");
  },

  // 7) Mi cuenta del cliente: saldo, notas, «No la reconozco» (sin enviarla) y día de pago.
  async 7() {
    const duena = await sesion(CUENTA_DUENA);
    const cliente = await idDe(duena, CLIENTE_HOY);
    const respuesta = duena.waitForResponse((r) => /\/link$/.test(new URL(r.url()).pathname) && r.ok());
    await duena.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
    await duena.getByRole("button", { name: "Compartir su cuenta" }).click();
    const { link } = await (await respuesta).json();
    await duena.keyboard.press("Escape");
    const context = await telefono(browser);
    const page = await context.newPage();
    await page.goto(`/mi-cuenta/#t=${link.token}`);
    await page.getByRole("heading", { name: /^Hola, / }).waitFor({ timeout: 30_000 });
    await page.waitForLoadState("networkidle");
    await toma(7, page, async (marcar) => {
      await moverA(page, 210, 330);
      await espera(2600);
      const notas = page.getByRole("region", { name: "Tus notas" });
      await aLaVista(notas);
      await espera(1600);
      await tocar(page, notas.getByRole("button", { name: /^No la reconozco/ }).first(), { despues: 1600 });
      marcar("motivos");
      // Se ven los motivos y se regresa sin elegir: la duda no se envía.
      await espera(2600);
      await tocar(page, notas.getByRole("button", { name: "No, regresar" }), { despues: 1000 });
      const dia = page.getByRole("region", { name: "Día de pago" });
      await aLaVista(dia);
      const caja = await dia.boundingBox();
      if (caja) await moverA(page, caja.x + caja.width / 2, caja.y + caja.height / 2);
      marcar("diaDePago");
      await espera(3000);
    });
    await context.close();
  },

  // 8) Empleado: libreta sin corte y celular con cuatro dígitos.
  async 8() {
    const page = await sesion(CUENTA_EMPLEADO);
    await clientes(page);
    await toma(8, page, async (marcar) => {
      await moverA(page, 200, 300);
      await espera(1600);
      const secciones = page.getByRole("navigation", { name: "Secciones" });
      const caja = await secciones.boundingBox();
      if (caja) await moverA(page, caja.x + caja.width / 2, caja.y + caja.height / 2);
      marcar("secciones");
      await espera(1600);
      await tocar(page, fila(page, "Beto Saldana"), { despues: 1500 });
      await page.getByRole("heading", { name: "Beto Saldana", level: 2 }).waitFor();
      marcar("celular");
      await moverA(page, 200, 190);
      await espera(2600);
    });
  },

  // 9) Límite de crédito: «Pasa el límite». El límite de $1.00 se pone antes de grabar y
  // se quita al terminar: la toma es solo el intento de anotar de más.
  async 9() {
    const page = await sesion(CUENTA_DUENA);
    const cliente = await idDe(page, CLIENTE_LIMITE);
    const abrir = async () => {
      await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
      await page.getByRole("heading", { name: CLIENTE_LIMITE, level: 2 }).waitFor();
      await page.waitForLoadState("networkidle");
    };
    await abrir();
    const seccion = page.getByRole("region", { name: "Límite de crédito" });
    guardar(ARCHIVO_DATOS, "limitePuesto", true);
    await seccion.getByRole("button", { name: /su límite$/ }).click();
    const limite = page.getByRole("dialog", { name: /^Límite de crédito de / });
    await limite.getByLabel("Límite, en pesos").fill("1");
    await limite.getByRole("button", { name: "Guardar límite de $1.00" }).click();
    await limite.waitFor({ state: "hidden", timeout: 20_000 });
    await abrir();
    await toma(9, page, async (marcar) => {
      await aLaVista(seccion);
      const caja = await seccion.boundingBox();
      if (caja) await moverA(page, caja.x + caja.width / 2, caja.y + caja.height / 2);
      await espera(700);
      await tocar(page, page.getByRole("button", { name: /^Anotar fiado/ }), { antes: 200, despues: 600 });
      const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
      await teclear(page, hoja, "2");
      await hoja.getByRole("status").filter({ hasText: "Pasa el límite" }).waitFor({ timeout: 10_000 });
      marcar("pasaElLimite");
      await espera(3200);
    });
    await quitarLimite(page);
  },

  // 10) Corte, En la calle, Por revisar y modo mostrador.
  async 10() {
    const page = await sesion(CUENTA_DUENA);
    await clientes(page);
    const secciones = page.getByRole("navigation", { name: "Secciones" });
    await toma(10, page, async (marcar) => {
      await espera(300);
      await tocar(page, secciones.getByRole("link", { name: /Corte/ }), { antes: 250, despues: 400 });
      await page.getByRole("heading", { level: 1, name: "Corte", exact: true }).waitFor();
      marcar("corte");
      await espera(1300);
      await desplazar(page, 380, { ms: 1700 });
      await espera(700);
      await tocar(page, secciones.getByRole("link", { name: /En la calle/ }), { despues: 400 });
      await page.getByRole("heading", { level: 1, name: "Fiado en la calle", exact: true }).waitFor();
      marcar("enLaCalle");
      await espera(1300);
      await desplazar(page, 560, { ms: 2000 });
      await espera(700);
      await page.goto("/excepciones/");
      await page.getByRole("heading", { level: 1, name: "Por revisar", exact: true }).waitFor();
      marcar("porRevisar");
      await espera(2000);
      await page.goto("/mostrador/");
      await page.getByRole("heading", { level: 1, name: "Modo mostrador", exact: true }).waitFor();
      marcar("mostrador");
      await espera(900);
      const activar = page.getByRole("button", { name: "Activar la bocina" });
      if ((await activar.count()) > 0) await tocar(page, activar.first(), { antes: 250, despues: 500 });
      await espera(2400);
    });
  },
};

const CLIENTE_FORMAS = "Lupita Ficticia";

// 11) Las otras dos formas de cobrar: solicitud al celular (solo la confirmación del número;
// no se manda) y link de pago. 12) «Se pagó por fuera» cierra esa misma nota de $0.01.
Object.assign(ESCENAS, {
  async 11() {
    const page = await sesion(CUENTA_DUENA);
    const cliente = await idDe(page, CLIENTE_FORMAS);
    if (cliente.examplePhone) throw new Error(`${CLIENTE_FORMAS} es de ejemplo: no muestra la confirmación del número.`);
    const abrir = async () => {
      await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
      await page.getByRole("heading", { name: CLIENTE_FORMAS, level: 2 }).waitFor();
      await page.waitForLoadState("networkidle");
    };
    await abrir();
    if (cliente.availableCents === 0) {
      await page.getByRole("button", { name: /^Anotar fiado/ }).click();
      const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
      const teclado = hoja.getByRole("group", { name: "Teclado de montos" });
      for (const tecla of ["0", "Escribir centavos", "0", "1"]) await teclado.getByRole("button", { name: tecla, exact: true }).click();
      await hoja.getByRole("button", { name: "Pan", exact: true }).click();
      await hoja.getByRole("button", { name: /^Anotar \$0\.01/ }).click();
      await hoja.waitFor({ state: "hidden", timeout: 20_000 });
      await abrir();
    }
    await toma(11, page, async (marcar) => {
      await espera(500);
      await tocar(page, page.getByRole("button", { name: "Cobrar todo: $0.01" }), { antes: 250, despues: 900 });
      const hoja = page.getByRole("dialog", { name: /^Cobrar a / });
      await tocar(page, hoja.getByRole("button", { name: "Mandar el cobro a su celular" }), { antes: 250, despues: 500 });
      await hoja.getByRole("button", { name: "Sí, mandar el cobro" }).waitFor();
      marcar("confirmacion");
      await espera(3000);
      // No se manda: se regresa y se crea el link de pago.
      await tocar(page, hoja.getByRole("button", { name: "No, regresar" }), { antes: 250, despues: 800 });
      await tocar(page, hoja.getByRole("button", { name: "Crear un link de pago" }), { antes: 250, despues: 300 });
      await page.waitForURL(/\/cobro\/\?id=/, { timeout: 30_000 });
      await page.waitForLoadState("networkidle");
      marcar("link");
      await espera(4000);
    });
    // El link no se paga: se cancela el cobro para dejar libre la nota.
    page.once("dialog", (dialogo) => dialogo.accept());
    await page.getByRole("button", { name: "Cancelar este cobro" }).click();
    await espera(1500);
    const confirmar = page.getByRole("button", { name: /^Sí, cancelar/ });
    if ((await confirmar.count()) > 0) await confirmar.click();
    await espera(2500);
  },

  async 12() {
    const page = await sesion(CUENTA_DUENA);
    const cliente = await idDe(page, CLIENTE_FORMAS);
    await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
    await page.getByRole("heading", { name: CLIENTE_FORMAS, level: 2 }).waitFor();
    await page.waitForLoadState("networkidle");
    await toma(12, page, async (marcar) => {
      await espera(600);
      await tocar(page, page.getByRole("button", { name: "Se pagó por fuera la nota Pan" }), { antes: 250, despues: 900 });
      const hoja = page.getByRole("dialog", { name: "¿Se pagó por fuera?" });
      marcar("pregunta");
      await espera(2200);
      await tocar(page, hoja.getByRole("button", { name: /^Cerrar la nota/ }), { antes: 250, despues: 400 });
      await hoja.waitFor({ state: "hidden", timeout: 20_000 });
      marcar("cerrada");
      await espera(2600);
    });
  },
});

/** Deja al cliente de la escena 9 sin límite. Se puede correr las veces que haga falta. */
async function quitarLimite(page) {
  const cliente = await idDe(page, CLIENTE_LIMITE);
  if (cliente.creditLimitCents != null) {
    await page.goto(`/cliente/?id=${encodeURIComponent(cliente.id)}`);
    await page.getByRole("button", { name: "Cambiar su límite" }).click();
    const limite = page.getByRole("dialog", { name: /^Límite de crédito de / });
    await limite.getByRole("button", { name: "Quitar el límite" }).click();
    await limite.waitFor({ state: "hidden", timeout: 20_000 });
  }
  const despues = await idDe(page, CLIENTE_LIMITE);
  if (despues.creditLimitCents != null) throw new Error(`${CLIENTE_LIMITE} sigue con límite: quítalo a mano.`);
  guardar(ARCHIVO_DATOS, "limitePuesto", false);
  console.log(`   ${CLIENTE_LIMITE} quedó sin límite.`);
}

const pedido = process.argv.slice(2);
const orden = pedido.includes("todas") ? Object.keys(ESCENAS) : pedido;
if (orden.length === 0) {
  console.log("Uso: node video/tomas.mjs <escenas…|todas|limpiar>");
  process.exit(1);
}
browser = await abrirNavegador();
let falla = null;
try {
  for (const cual of orden) {
    if (cual === "limpiar") {
      await quitarLimite(await sesion(CUENTA_DUENA));
      continue;
    }
    if (!ESCENAS[cual]) throw new Error(`No hay escena ${cual}.`);
    console.log(`Escena ${cual}`);
    await ESCENAS[cual]();
  }
} catch (error) {
  falla = error;
  // Pase lo que pase, la tienda no se queda con el límite de la escena 9.
  if (leer(ARCHIVO_DATOS).limitePuesto) {
    try {
      await quitarLimite(await sesion(CUENTA_DUENA));
    } catch (otra) {
      console.error(`No se pudo quitar el límite: ${otra.message}`);
    }
  }
} finally {
  await browser.close();
}
if (falla) {
  console.error(`Falló: ${falla.message}`);
  process.exit(1);
}
