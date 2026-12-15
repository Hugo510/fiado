import { expect, test, type Browser, type Page } from "@playwright/test";
import { paso, type Bitacora } from "./registro";
import {
  CUENTA_DUENA,
  abrirCliente,
  buscarEnLibreta,
  cobrarConCodigo,
  comprobantesDe,
  demoraDelAviso,
  entrar,
  esperarPago,
  pesos,
  teclear,
  type Sesion,
} from "./tienda-prod";

/**
 * Los dos pagos de verdad que la siembra del jurado deja pendientes, cobrados
 * con código por la dueña del jurado: la nota de Paty y un abono de Beto.
 * `npm run humo:jurado`. Quien ya tiene su comprobante se salta: repetirlo no
 * cobra dos veces.
 */

const PAGO_LARGO_MS = 8 * 60_000;
/** El abono de Beto, en pesos. No puede ser menor al abono mínimo del negocio. */
const ABONO_BETO = process.env.JURADO_ABONO_BETO ?? "0.50";

/**
 * Con `JURADO_MINIMO_TEMPORAL=1`, si el abono no alcanza el abono mínimo del
 * negocio, la dueña lo baja a ese abono en Ajustes, crea el cobro y lo regresa
 * a como estaba antes de esperar el pago. Sin la variable, los ajustes no se tocan.
 */
const MINIMO_TEMPORAL = process.env.JURADO_MINIMO_TEMPORAL === "1";

let duena: Sesion | null = null;

/** La dueña cambia el abono mínimo del negocio en Ajustes. */
async function fijarAbonoMinimo(page: Page, cents: number): Promise<void> {
  await page.goto("/cuenta/");
  const campo = page.getByLabel("Abono mínimo, en pesos");
  await expect(campo).toBeVisible({ timeout: 30_000 });
  if ((await campo.inputValue()) === (cents / 100).toFixed(2)) return;
  await campo.fill((cents / 100).toFixed(2));
  await page.getByRole("button", { name: `Guardar abono mínimo de ${pesos(cents)}` }).click();
  await expect(page.getByText(`Abono mínimo: ${pesos(cents)}`)).toBeVisible({ timeout: 20_000 });
}

async function sesion(browser: Browser, bitacora: Bitacora): Promise<Page> {
  duena ??= await entrar(browser, CUENTA_DUENA);
  bitacora.vigilar(duena.page, "dueña del jurado");
  return duena.page;
}

test.afterAll(async () => {
  await duena?.context.close();
  duena = null;
});

async function clienteDe(page: Page, nombre: string): Promise<string> {
  const id = await buscarEnLibreta(page, nombre);
  if (!id) throw new Error(`${nombre} no está en la libreta: corre antes npm run seed:jurado.`);
  return id;
}

async function terminar(page: Page, bitacora: Bitacora, id: string, nombre: string): Promise<void> {
  const comprobantes = await comprobantesDe(page, id);
  expect(comprobantes.length, `${nombre} no tiene comprobante`).toBeGreaterThan(0);
  const [ultimo] = comprobantes;
  const lista = page.getByRole("region", { name: "Comprobantes" });
  await expect(lista.getByRole("link").first()).toContainText(ultimo.folio);
  bitacora.nota(`${nombre} tiene su comprobante ${ultimo.folio} por ${pesos(ultimo.amountCents)}: ${demoraDelAviso(ultimo)}.`);
  await lista.scrollIntoViewIfNeeded();
  await bitacora.captura(page, "comprobantes");
}

test("4. Paty paga su nota de $1.00", async ({ browser }) => {
  test.setTimeout(PAGO_LARGO_MS);
  await paso("4-paty", "Paty Ochoa: su nota de $1.00 con código", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const id = await clienteDe(page, "Paty Ochoa");
    const cuenta = await abrirCliente(page, id);
    const enCurso = cuenta.pendingCharges.find((charge) => charge.channel === "QR");
    if (cuenta.customer.balanceCents === 0) {
      bitacora.nota("Paty ya estaba al corriente: no se cobró otra vez.");
    } else {
      if (enCurso) {
        await page.goto(`/cobro/?id=${encodeURIComponent(enCurso.id)}`);
      } else {
        expect(cuenta.customer.availableCents, "Lo que debe Paty").toBe(100);
        await page.getByRole("button", { name: "Cobrar todo: $1.00" }).click();
        await cobrarConCodigo(page);
      }
      const segundos = await esperarPago(page, bitacora, "$1.00", "Paty Ochoa, su nota");
      bitacora.nota(`Pagado: ${segundos} s desde que el código estuvo en pantalla (incluye a la persona).`);
      const despues = await abrirCliente(page, id);
      expect(despues.customer.balanceCents).toBe(0);
      await expect(page.getByText("Al corriente").first()).toBeVisible();
    }
    await terminar(page, bitacora, id, "Paty");
  });
});

test("4. Beto paga un abono", async ({ browser }) => {
  test.setTimeout(PAGO_LARGO_MS);
  await paso("4-beto", `Beto Saldana: abono de $${ABONO_BETO} con código`, async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const id = await clienteDe(page, "Beto Saldana");
    const cuenta = await abrirCliente(page, id);
    const cents = Math.round(Number(ABONO_BETO) * 100);
    const yaAbono = (await comprobantesDe(page, id)).length > 0;
    const enCurso = cuenta.pendingCharges.find((charge) => charge.channel === "QR");
    if (yaAbono) {
      bitacora.nota("Beto ya tenía un abono con comprobante: no se cobró otra vez.");
    } else {
      if (enCurso) {
        await page.goto(`/cobro/?id=${encodeURIComponent(enCurso.id)}`);
      } else {
        const minimo = Number(duena!.me.store.minPartialCents);
        const bajar = MINIMO_TEMPORAL && cents < minimo;
        try {
          if (bajar) {
            await fijarAbonoMinimo(page, cents);
            bitacora.nota(`Abono mínimo del negocio bajado de ${pesos(minimo)} a ${pesos(cents)} para este cobro.`);
            await abrirCliente(page, id);
          }
          await page.getByRole("button", { name: "Solo una parte" }).click();
          const parte = page.getByRole("dialog", { name: "Cobrar una parte a Beto" });
          await teclear(parte, ABONO_BETO);
          const aviso = parte.getByRole("alert");
          if ((await aviso.count()) > 0) {
            await bitacora.captura(page, "abono-rechazado");
            throw new Error(`La tienda no deja cobrar un abono de ${pesos(cents)}: ${await aviso.first().innerText()}`);
          }
          await parte.getByRole("button", { name: `Cobrar ${pesos(cents)}`, exact: true }).click();
          await cobrarConCodigo(page);
        } finally {
          // El mínimo solo cuenta al crear el cobro: se regresa antes de esperar el pago.
          if (bajar) {
            const cobro = page.url();
            await fijarAbonoMinimo(page, minimo);
            bitacora.nota(`Abono mínimo del negocio de vuelta en ${pesos(minimo)}.`);
            if (/\/cobro\/\?id=/.test(cobro)) await page.goto(cobro);
          }
        }
      }
      const monto = pesos(enCurso?.amountCents ?? cents);
      const segundos = await esperarPago(page, bitacora, monto, "Beto Saldana, abono");
      bitacora.nota(`Pagado: ${segundos} s desde que el código estuvo en pantalla (incluye a la persona).`);
      const despues = await abrirCliente(page, id);
      expect(despues.customer.balanceCents).toBe(cuenta.customer.balanceCents - (enCurso?.amountCents ?? cents));
    }
    await terminar(page, bitacora, id, "Beto");
  });
});
