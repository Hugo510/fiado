/**
 * El recorrido del jurado en la tienda de demostración, de punta a punta:
 * anota un fiado, cobra una parte, abre la cuenta del cliente en otra pestaña,
 * simula el pago y comprueba el folio. Después, lo que la demostración no deja
 * hacer y cómo se restablece.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const ROOT = path.resolve(__dirname, "..", "..");
const API = `http://localhost:${process.env.DEMO_API_PORT ?? 8788}`;
const BAND = "Tienda de demostración. Los datos son ficticios.";

async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      authorization: "Bearer dev-owner",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** `npm run demo:reset`: el mismo caso de uso que el botón y que el restablecimiento nocturno. */
function resetDemo(): void {
  execFileSync(process.execPath, ["scripts/py.mjs", "--demo", "-m", "fiado_local.demo"], {
    cwd: ROOT,
    stdio: "pipe",
  });
}

async function enter(page: Page, who: "dueña" | "empleado"): Promise<void> {
  await page.goto("/entrar/");
  // La franja ya está antes de entrar: lo dice la ruta de salud.
  await expect(page.getByRole("note")).toHaveText(BAND);
  await page.getByRole("button", { name: new RegExp(`Entrar como ${who}`, "i") }).click();
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeAttached();
}

async function expectNoViolations(page: Page): Promise<void> {
  await page.waitForTimeout(600); // que terminen las animaciones: si no, el contraste da falsos positivos
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

test.beforeEach(() => resetDemo());

test("el jurado recorre la tienda: anota, cobra una parte, ve la cuenta del cliente, simula el pago y comprueba el folio", async ({
  page,
  context,
}) => {
  await enter(page, "dueña");
  await expect(page.getByRole("note")).toHaveText(BAND);
  await expect(page.getByText("Tienda El Girasol").first()).toBeVisible();
  const tour = page.getByRole("region", { name: "Recorrido" });
  await expect(tour.getByText("0 de 5 pasos")).toBeVisible();
  // La siembra: seis clientes ficticios, y hoy le toca día de pago a una.
  await expect(page.getByRole("region", { name: /Hoy cobra/ })).toContainText("Chela");
  await expectNoViolations(page);

  // 1. Anota un fiado.
  await page.getByRole("searchbox").fill("beto 45 pan");
  await page.getByRole("button", { name: /Anotar \$45\.00 de pan a Beto Saldana/i }).click();
  await expect(tour.getByText("1 de 5 pasos")).toBeVisible();

  // 2. Cobra una parte.
  await page.getByRole("link", { name: /Beto Saldana/ }).click();
  await expect(page.getByRole("heading", { name: "Beto Saldana" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveText(BAND);
  await page.getByRole("button", { name: "Solo una parte" }).click();
  const sheet = page.getByRole("dialog", { name: /Cobrar una parte/ });
  // La hoja tapa la franja de la página y trae la suya.
  await expect(sheet.getByText(BAND)).toBeVisible();
  for (const key of ["1", "0", "0"]) {
    await sheet
      .getByRole("group", { name: "Teclado de montos" })
      .getByRole("button", { name: key, exact: true })
      .click();
  }
  await sheet.getByRole("button", { name: "Cobrar $100.00" }).click();
  // La solicitud al celular está apagada: la lista de celulares nace vacía.
  const how = page.getByRole("dialog", { name: /Cobrar a Beto/ });
  await expect(how.getByText("En la demostración solo sale a celulares autorizados.")).toBeVisible();
  // Beto es un cliente de ejemplo, con celular ficticio: el botón explica por qué no sale.
  await how.getByRole("button", { name: "Mandar el cobro a su celular" }).click();
  await expect(how.getByText(/Es un cliente de ejemplo con número ficticio/)).toBeVisible();
  await expect(how.getByRole("button", { name: "Agregar cliente" })).toBeVisible();
  await how.getByRole("button", { name: "Regresar" }).click();
  await how.getByRole("button", { name: "Cobrar $100.00 con código" }).click();
  await expect(page).toHaveURL(/\/cobro\/\?id=/);
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Simular que el cliente pagó" })).toBeVisible();
  await expectNoViolations(page);
  const chargeUrl = page.url();

  // 3. Abre la cuenta del cliente, en otra pestaña.
  await page.getByRole("link", { name: "Volver a la cuenta" }).click();
  await page.getByRole("button", { name: "Compartir su cuenta" }).click();
  const [client] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("link", { name: "Abrir la cuenta de Beto en otra pestaña" }).click(),
  ]);
  await expect(client.getByRole("note")).toHaveText(BAND);
  await expect(client.getByText("Tienda El Girasol").first()).toBeVisible();
  await expect(client.getByText("Pan", { exact: true })).toBeVisible();
  await expectNoViolations(client);

  // 4. Simula el pago, desde el cobro pendiente del mostrador.
  await page.goto(chargeUrl);
  await page.getByRole("button", { name: "Simular que el cliente pagó" }).click();
  await expect(page.getByRole("heading", { name: "Pagado" })).toBeVisible();

  // El comprobante dice que es de demostración y nunca «confirmado por CoDi».
  await page.getByRole("link", { name: "Ver el comprobante" }).click();
  const receipt = page.getByRole("article", { name: /Comprobante F-/ });
  await expect(receipt.getByText("Pago de demostración. No se movió dinero.")).toBeVisible();
  await expect(receipt.getByText("De demostración", { exact: true })).toBeVisible();
  await expect(receipt.getByText("Pago simulado, en el mostrador")).toBeVisible();
  await expect(page.getByText(/confirmado por CoDi/i)).toHaveCount(0);
  await expect(receipt.getByText(/CoDi/)).toHaveCount(0);
  await expectNoViolations(page);

  // El cliente ve su abono y su comprobante, también marcado.
  await client.reload();
  await expect(client.getByText(/F-[A-Z0-9]{4}-[A-Z0-9]{4}/).first()).toBeVisible();
  await expect(client.getByText(/confirmado por CoDi/i)).toHaveCount(0);

  // 5. Comprueba el folio: la comprobación pública, en otra pestaña.
  const [check] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("link", { name: "Comprobar este folio en otra pestaña" }).click(),
  ]);
  await expect(check.getByText("De demostración. El comprobante existe, pero no se movió dinero.")).toBeVisible();
  await expect(check.getByText("Pago de demostración. No se movió dinero.")).toBeVisible();
  await expect(check.getByText(/Válido|confirmado por CoDi/i)).toHaveCount(0);
  await expect(check.getByRole("note")).toHaveText(BAND);
  await expectNoViolations(check);

  // El recorrido quedó completo, y el avance sigue ahí al volver.
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Recorrido" }).getByText("Recorrido completo")).toBeVisible();
  await page.getByRole("button", { name: "Ocultar el recorrido" }).click();
  await expect(page.getByRole("region", { name: "Recorrido" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Mostrar el recorrido" })).toBeVisible();

  // En el corte, lo simulado va aparte de lo cobrado.
  await page.getByRole("link", { name: "Corte" }).click();
  const simulated = page.getByRole("region", { name: "Pagos simulados" });
  await expect(simulated).toContainText("$175.00"); // los $75.00 de la siembra y este abono
  await expect(simulated).toContainText("No se movió dinero y no cuenta en lo cobrado.");
  await expect(page.getByText("Cobrado hoy").locator("..")).toContainText("$0.00");
  await expectNoViolations(page);
});

test("el cliente simula su propio pago desde su celular y su pantalla nunca dice «confirmado por CoDi»", async ({
  page,
}) => {
  const { customers } = await api<{ customers: { id: string; name: string }[] }>("GET", "/api/customers");
  const lalo = customers.find((customer) => customer.name.startsWith("Lalo"));
  if (!lalo) throw new Error("La siembra no trae a Lalo");
  const { link } = await api<{ link: { path: string } }>("GET", `/api/customers/${lalo.id}/link`);

  await page.goto(link.path);
  await expect(page.getByRole("note")).toHaveText(BAND);
  await page.getByRole("button", { name: /Pagar/ }).first().click();
  await page.getByRole("radio", { name: /código/i }).check();
  await page.getByRole("button", { name: /^Pagar \$450\.00/ }).click();
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  await page.getByRole("button", { name: "Simular que el cliente pagó" }).click();

  await expect(page.getByRole("heading", { name: "Pagado" })).toBeVisible();
  await expect(page.getByText("Pago de demostración. No se movió dinero.")).toBeVisible();
  await expect(page.getByText("Ya no debes nada")).toBeVisible();
  await expect(page.getByText(/confirmado por CoDi/i)).toHaveCount(0);
  await expectNoViolations(page);
});

test("la dueña restablece la demostración; el empleado no puede", async ({ page, browser }) => {
  await enter(page, "dueña");
  await page.getByRole("searchbox").fill("paty 999 prueba");
  await page.getByRole("button", { name: /Anotar \$999\.00 de prueba a Paty/i }).click();
  await expect(page.getByText("5 de 6 clientes deben")).toBeVisible();

  await page.getByRole("link", { name: "Ajustes" }).click();
  await page.getByRole("button", { name: "Restablecer la demostración" }).click();
  const confirm = page.getByRole("dialog", { name: "¿Restablecer la demostración?" });
  await expect(confirm).toContainText("No se puede deshacer.");
  await expectNoViolations(page);
  await confirm.getByRole("button", { name: "Sí, restablecer la demostración" }).click();
  await expect(page.getByText("Demostración restablecida")).toBeVisible();

  await page.getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByText("4 de 6 clientes deben")).toBeVisible();
  await expect(page.getByRole("region", { name: "Recorrido" }).getByText("0 de 5 pasos")).toBeVisible();

  const other = await browser.newContext();
  const employee = await other.newPage();
  await enter(employee, "empleado");
  await employee.getByRole("link", { name: "Ajustes" }).click();
  await expect(employee.getByRole("heading", { name: "Ajustes", exact: true })).toBeVisible();
  await expect(employee.getByRole("button", { name: "Restablecer la demostración" })).toHaveCount(0);
  await other.close();
});
