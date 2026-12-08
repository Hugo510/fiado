import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  account,
  accountLink,
  device,
  fridaysWithAutoPush,
  pastThursdayAndFriday,
  payWithSimulator,
  receiptCheckPath,
  receiptsOf,
  resetClock,
  resetTable,
  runPayday,
  seedCustomer,
  setClock,
} from "./tienda";

/**
 * Revisión automática de accesibilidad (axe-core, reglas WCAG 2.1 A y AA) de
 * las pantallas de «Fiado de dos lados», del lado de la tienda y del cliente,
 * con sus hojas abiertas. Una revisión automática no sustituye a la prueba con
 * lector de pantalla: detecta contraste, nombres, roles y estructura.
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const { thursday, friday } = pastThursdayAndFriday();

async function expectAccessible(page: Page, where: string): Promise<void> {
  // Las entradas suaves cambian la opacidad: se mide el color final, no uno de paso.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = violations.map(
    (violation) =>
      `${where}: ${violation.id} (${violation.impact}) en ${violation.nodes
        .map((node) => `${node.target.join(" ")} [${node.any.map((check) => check.message).join("; ")}]`)
        .join(", ")}`,
  );
  expect.soft(summary).toEqual([]);
}

async function phone(browser: Browser, path: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(path);
  return page;
}

test.beforeEach(() => resetTable());
test.afterEach(() => resetClock());

test("las pantallas de la tienda no tienen fallas automáticas de accesibilidad", async ({
  browser,
}) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos y pan", 9_000],
  ]);
  // «Hoy cobran» necesita un viernes: esta prueba corre con el reloj simulado.
  setClock(`${thursday} 12:00`);
  await fridaysWithAutoPush(lupita.id);
  runPayday(`${friday} 10:05`);
  const [cobro] = (await account(lupita.id)).pendingCharges;
  const { page } = await device(browser, "dueña");

  // Libreta con «Hoy cobran» y las acciones de un cliente del día.
  await page.goto("/");
  const hoy = page.getByRole("region", { name: "Hoy cobran" });
  await expect(hoy.getByRole("button", { name: new RegExp(lupita.name) })).toBeVisible();
  await expectAccessible(page, "Libreta");
  await hoy.getByRole("button", { name: new RegExp(lupita.name) }).click();
  await expect(page.getByRole("dialog", { name: `Hoy cobra ${lupita.firstName}` })).toBeVisible();
  await expectAccessible(page, "Hoy cobran: acciones");
  await page.keyboard.press("Escape");

  // El cliente paga: queda un comprobante y saldo en cero.
  payWithSimulator(cobro.id);
  await expect.poll(async () => (await receiptsOf(lupita.id)).receipts.length).toBe(1);
  const [comprobante] = (await receiptsOf(lupita.id)).receipts;

  const chuy = await seedCustomer([["Garrafón", 4_400]]);
  await page.goto(`/cliente/?id=${encodeURIComponent(chuy.id)}`);
  await expect(page.getByRole("heading", { name: chuy.name })).toBeVisible();
  await expectAccessible(page, "Cliente");

  await page.getByRole("button", { name: "Fijar su día de pago" }).click();
  await expect(page.getByRole("dialog", { name: `Día de pago de ${chuy.firstName}` })).toBeVisible();
  await expectAccessible(page, "Hoja del día de pago");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Solo una parte" }).click();
  await expect(page.getByRole("dialog", { name: /Cobrar una parte/ })).toBeVisible();
  await expectAccessible(page, "Hoja de cobrar una parte");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Compartir su cuenta" }).click();
  const compartir = page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
  await expect(compartir.getByRole("img", { name: /Código de la cuenta de/ })).toBeVisible();
  await expectAccessible(page, "Hoja de compartir su cuenta");
  await page.keyboard.press("Escape");

  await page.goto(`/comprobante/?id=${encodeURIComponent(comprobante.id)}`);
  await expect(page.getByRole("article", { name: /Comprobante F-/ })).toBeVisible();
  await expectAccessible(page, "Comprobante en la tienda");

  await page.goto("/corte/");
  await expect(page.getByLabel("Folio del comprobante")).toBeVisible();
  await page.getByLabel("Folio del comprobante").fill("F-ZZZZ-ZZZZ");
  await page.getByRole("button", { name: "Comprobar F-ZZZZ-ZZZZ" }).click();
  await expect(page.getByText(/Puede ser falso/)).toBeVisible();
  await expectAccessible(page, "Corte y búsqueda de comprobante");

  await page.goto("/cuenta/");
  const ajustes = page.getByRole("region", { name: "Ajustes del negocio" });
  await expect(ajustes.getByRole("switch", { name: /Link de pago al cobrar/ })).not.toBeChecked();
  await ajustes.getByRole("button", { name: /Primer cobro/ }).click();
  const horas = page.getByRole("dialog", { name: "Hora del primer cobro" });
  await expect(horas.getByRole("radio", { name: "10:00" })).toBeChecked();
  await expectAccessible(page, "Lista de horas");
  await horas.getByRole("button", { name: "Cerrar" }).click();
  await expectAccessible(page, "Ajustes del negocio");

  await page.goto("/privacidad/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expectAccessible(page, "Aviso de privacidad");
});

test("las pantallas del cliente no tienen fallas automáticas de accesibilidad", async ({
  browser,
}) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos y pan", 9_000],
  ]);
  const enlace = await accountLink(lupita.id);
  const cliente = await phone(browser, enlace);
  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();
  await expectAccessible(cliente, "Mi cuenta");

  await cliente.getByRole("button", { name: "Elegir mi día de pago" }).click();
  const hoja = cliente.getByRole("dialog", { name: "Tu día de pago" });
  await hoja.getByRole("button", { name: "viernes" }).click();
  await expectAccessible(cliente, "Tu día de pago");
  await cliente.keyboard.press("Escape");

  // Pagar: con un error de monto a la vista y luego esperando el pago.
  await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();
  await expect(cliente.getByRole("heading", { name: "Pagar" })).toBeVisible();
  await cliente.getByRole("radio", { name: /Otra cantidad/ }).check();
  await cliente.getByLabel("Cantidad en pesos").fill("5");
  await expect(cliente.locator("main").getByRole("alert")).toContainText("El abono mínimo");
  await expectAccessible(cliente, "Pagar, con error");
  await cliente.getByLabel("Cantidad en pesos").fill("100");
  await cliente.keyboard.press("Enter");
  await expect(cliente.getByRole("status").filter({ hasText: "Esperando tu pago" })).toBeVisible();
  await expectAccessible(cliente, "Pagar, esperando");

  const [cobro] = (await account(lupita.id)).pendingCharges;
  payWithSimulator(cobro.id);
  await expect(cliente.getByRole("heading", { name: "Pagado" })).toBeVisible();
  await expectAccessible(cliente, "Pagado");
  await cliente.getByRole("button", { name: "Ver comprobante" }).click();
  await expect(cliente.getByRole("article", { name: /Comprobante F-/ })).toBeVisible();
  await expectAccessible(cliente, "Comprobante del cliente");

  // La comprobación pública: válida y con un enlace inventado.
  const [{ id }] = (await receiptsOf(lupita.id)).receipts;
  const valido = await phone(browser, await receiptCheckPath(id));
  await expect(valido.getByText("Válido. Este pago sí se recibió.")).toBeVisible();
  await expectAccessible(valido, "Comprobación pública, válido");
  const invalido = await phone(browser, `/comprobante/#r=${id}.${"A".repeat(43)}`);
  await expect(invalido.getByText(/Puede ser falso/)).toBeVisible();
  await expectAccessible(invalido, "Comprobación pública, puede ser falso");

  // Un enlace de cuenta que no sirve.
  const sinAcceso = await phone(browser, "/mi-cuenta/#t=noexiste.1." + "A".repeat(43));
  await expect(sinAcceso.locator("main")).toContainText(/enlace/i);
  await expectAccessible(sinAcceso, "Mi cuenta, enlace que no sirve");
});
