import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  account,
  device,
  fridaysWithAutoPush,
  openCustomer,
  pastThursdayAndFriday,
  payWithSimulator,
  receiptsOf,
  resetClock,
  runPayday,
  seedCustomer,
  setClock,
} from "./tienda";

/**
 * Página de inicio pública y «Mandar por WhatsApp». Sin sesión, «/» presenta
 * Fiado; con sesión sigue siendo la libreta. WhatsApp es un enlace con el texto
 * ya escrito: lo manda la tienda desde su teléfono, y el celular del cliente
 * solo va en el enlace cuando lo usa la dueña.
 */

const TITULAR = "La libreta de tu tienda, con cobro CoDi y los dos lados de la confianza";

/** Cambia las banderas de /config.json como lo haría otro despliegue. */
async function withFlags(page: Page, flags: Record<string, boolean>): Promise<void> {
  await page.route("**/config.json", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...flags } });
  });
}

function whatsappText(href: string | null): { number: string; text: string } {
  const url = new URL(href ?? "");
  expect(url.origin).toBe("https://wa.me");
  return { number: url.pathname.slice(1), text: url.searchParams.get("text") ?? "" };
}

test("sin sesión, «/» es la página de inicio; con sesión, la libreta", async ({ page }) => {
  // Como nace en AWS: el alta de tiendas apagada (en local viene encendida).
  await withFlags(page, { selfServiceStores: false });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: TITULAR })).toBeVisible();
  for (const punto of [
    "Dueña y empleado, cada quien lo suyo",
    "Comprobante que se puede verificar",
    "Nota en duda",
    "Bocina de pagos",
    "Tres formas de cobrar con pey",
  ]) {
    await expect(page.getByRole("heading", { level: 3, name: punto })).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "Cómo funciona" })).toBeVisible();
  // El alta de tiendas está apagada: no se ofrece.
  await expect(page.getByRole("link", { name: "Registrar mi tienda" })).toHaveCount(0);
  // La página no carga nada de terceros.
  const ajenos = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => new URL(entry.name).host)
      .filter((host) => host !== window.location.host && !host.startsWith("localhost")),
  );
  expect(ajenos).toEqual([]);

  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((violation) => violation.id)).toEqual([]);

  await page.getByRole("main").getByRole("link", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/entrar\/$/);
  await page.getByRole("button", { name: /Entrar como dueña/i }).click();
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeAttached();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeAttached();
  await expect(page.getByRole("heading", { name: TITULAR })).toHaveCount(0);
});

test("«Registrar mi tienda» solo aparece con el alta de tiendas encendida", async ({ page }) => {
  await withFlags(page, { selfServiceStores: true });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: TITULAR })).toBeVisible();
  await expect(page.getByRole("link", { name: "Registrar mi tienda" })).toBeVisible();
});

test("con la página de inicio apagada, «/» sin sesión manda a Entrar como antes", async ({ page }) => {
  await withFlags(page, { publicLanding: false });
  await page.goto("/");
  await expect(page).toHaveURL(/\/entrar\/$/);
  await expect(page.getByRole("heading", { name: TITULAR })).toHaveCount(0);
});

test("compartir Mi cuenta por WhatsApp: con el celular solo para la dueña", async ({ browser }) => {
  const chela = await seedCustomer([["Pan", 4_500]]);

  const duena = await device(browser, "dueña");
  await openCustomer(duena.page, chela);
  await duena.page.getByRole("button", { name: "Compartir su cuenta" }).click();
  let hoja = duena.page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
  let enlace = hoja.getByRole("link", { name: "Mandar por WhatsApp" });
  await expect(enlace).toHaveAttribute("target", "_blank");
  const deDuena = whatsappText(await enlace.getAttribute("href"));
  expect(deDuena.number).toBe(`52${chela.phone}`);
  expect(deDuena.text).toContain("/mi-cuenta/");
  // «Copiar» sigue ahí como alternativa.
  await expect(hoja.getByRole("button", { name: "Copiar enlace" })).toBeVisible();

  const empleado = await device(browser, "empleado");
  await openCustomer(empleado.page, chela);
  await empleado.page.getByRole("button", { name: "Compartir su cuenta" }).click();
  hoja = empleado.page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
  enlace = hoja.getByRole("link", { name: "Mandar por WhatsApp" });
  const deEmpleado = whatsappText(await enlace.getAttribute("href"));
  expect(deEmpleado.number).toBe("");
  expect(deEmpleado.text).not.toContain(chela.phone);
});

test("recordatorio del día de pago por WhatsApp, con el monto", async ({ browser }) => {
  const { thursday, friday } = pastThursdayAndFriday();
  const beto = await seedCustomer([["Abarrotes", 8_000]]);
  try {
    setClock(`${thursday} 12:00`);
    await fridaysWithAutoPush(beto.id);
    setClock(`${friday} 10:05`);
    const { context, page } = await device(browser, "dueña");
    // WhatsApp no se abre de verdad: se atrapa la dirección a la que iría.
    await context.route(/^https:\/\/wa\.me\//, (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }),
    );

    await page.goto("/");
    const hoy = page.getByRole("region", { name: "Hoy cobran" });
    await hoy.getByRole("button", { name: new RegExp(beto.name) }).click();
    const acciones = page.getByRole("dialog", { name: `Hoy cobra ${beto.firstName}` });
    await expect(acciones.getByRole("button", { name: "Compartir recordatorio" })).toBeVisible();
    const [pestana] = await Promise.all([
      context.waitForEvent("page"),
      acciones.getByRole("button", { name: "Mandar por WhatsApp" }).click(),
    ]);
    await pestana.waitForURL(/^https:\/\/wa\.me\//);
    const { number, text } = whatsappText(pestana.url());
    expect(number).toBe(`52${beto.phone}`);
    expect(text).toContain(`${beto.firstName}, hoy es tu día de pago`);
    expect(text).toContain("Debes $80.00");
    expect(text).toContain("/mi-cuenta/");
  } finally {
    resetClock();
  }
});

test("compartir el comprobante por WhatsApp, con folio y monto", async ({ browser }) => {
  const paty = await seedCustomer([["Leche", 2_600]]);
  const { page } = await device(browser, "empleado");
  await openCustomer(page, paty);
  await page.getByRole("button", { name: "Cobrar todo: $26.00" }).click();
  await page.getByRole("button", { name: "Cobrar $26.00 con código" }).click();
  await expect(page).toHaveURL(/\/cobro\/\?id=/);
  const [cobro] = (await account(paty.id)).pendingCharges;
  payWithSimulator(cobro.id);
  await expect.poll(async () => (await receiptsOf(paty.id)).receipts.length).toBe(1);
  const [comprobante] = (await receiptsOf(paty.id)).receipts;

  await page.goto(`/comprobante/?id=${encodeURIComponent(comprobante.id)}`);
  const enlace = page.getByRole("link", { name: "Mandar por WhatsApp" });
  const { number, text } = whatsappText(await enlace.getAttribute("href"));
  expect(number).toBe("");
  expect(text).toContain(`Comprobante ${comprobante.folio}`);
  expect(text).toContain("por $26.00");
  expect(text).toContain("/comprobante/");
  await expect(page.getByRole("button", { name: "Copiar enlace" })).toBeVisible();
});
