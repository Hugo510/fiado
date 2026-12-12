import { expect, test, type Page } from "@playwright/test";
import {
  chargeIdOf,
  device,
  openCustomer,
  payWithSimulator,
  seedCustomer,
  type Seeded,
} from "./tienda";

/**
 * Recorrido A (el cliente entra a su cuenta) y la parte pública del E
 * (comprobar un comprobante), con dos navegadores: el del tendero, con sesión,
 * y el del cliente, sin sesión y solo con su enlace.
 */

/** El tendero abre «Compartir su cuenta» y copia el enlace, como lo mandaría por mensaje. */
async function shareAccount(page: Page, customer: Seeded): Promise<string> {
  await openCustomer(page, customer);
  await page.getByRole("button", { name: "Compartir su cuenta" }).click();
  const sheet = page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
  await expect(sheet.getByRole("img", { name: /Código de la cuenta de/ })).toBeVisible();
  return copyLink(page);
}

async function copyLink(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Copiar enlace" }).click();
  await expect(page.getByRole("button", { name: "Enlace copiado" })).toBeVisible();
  return page.evaluate(() => navigator.clipboard.readText());
}

async function payPart(page: Page, customer: Seeded, amount: string): Promise<void> {
  await openCustomer(page, customer);
  await page.getByRole("button", { name: "Solo una parte" }).click();
  const sheet = page.getByRole("dialog", { name: /Cobrar una parte/ });
  await expect(sheet.getByText("Se le puede cobrar hasta")).toBeVisible();
  await page.keyboard.type(amount);
  await sheet.getByRole("button", { name: `Cobrar $${amount}` }).click();
  await page.getByRole("button", { name: `Cobrar $${amount} con código` }).click();
  await expect(page).toHaveURL(/\/cobro\/\?id=/);
  payWithSimulator(chargeIdOf(page));
  await expect(page.getByRole("heading", { name: "Pagado" })).toBeVisible();
}

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("el tendero comparte la cuenta y el cliente, sin sesión, ve solo lo suyo", async ({
  browser,
}) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos y pan", 9_000],
  ]);
  const vecina = await seedCustomer([["Garrafón", 4_400]]);
  const mostrador = await device(browser, "empleado");
  await payPart(mostrador.page, lupita, "36.50");

  const url = await shareAccount(mostrador.page, lupita);
  expect(url).toMatch(/\/mi-cuenta\/#t=[0-9a-z]+\.1\.[\w-]{43}$/);
  const token = url.split("#t=")[1];

  // Otro navegador, sin sesión: el celular del cliente.
  const celular = await browser.newContext();
  const cliente = await celular.newPage();
  const requested: string[] = [];
  cliente.on("request", (request) => requested.push(request.url()));
  await cliente.goto(url);

  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();
  await expect(cliente).toHaveURL(/\/mi-cuenta\//);
  await expect(cliente.getByText("Debes en la tienda")).toBeVisible();
  await expect(cliente.getByRole("region", { name: "Tu saldo" })).toContainText("$203.50");
  const notas = cliente.getByRole("region", { name: "Tus notas" });
  await expect(notas.getByText("Abarrotes")).toBeVisible();
  await expect(notas.getByText("Faltan $113.50")).toBeVisible();
  await expect(notas.getByText("Refrescos y pan")).toBeVisible();
  const pagos = cliente.getByRole("region", { name: "Tus pagos" });
  await expect(pagos.getByRole("button", { name: /Abono/ })).toContainText("$36.50");
  // Nada de otra persona, ni su propio apellido o celular completo.
  const text = await cliente.locator("main").innerText();
  expect(text).not.toContain(vecina.firstName);
  expect(text).not.toContain("Garrafón");
  expect(text).not.toContain("Ficticia");
  expect(text).toMatch(/Celular terminado en \d{4}/);
  // El token viaja solo en el encabezado: nunca en una dirección.
  expect(requested.some((address) => address.includes("/public/account"))).toBe(true);
  expect(requested.filter((address) => address.includes(token))).toEqual([]);
  await expect(cliente.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(cliente.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");

  // Con teclado: abre su comprobante y lo comparte.
  await pagos.getByRole("button", { name: /Abono/ }).focus();
  await cliente.keyboard.press("Enter");
  const comprobante = cliente.getByRole("article", { name: /Comprobante F-/ });
  await expect(comprobante.getByText("Pago confirmado por CoDi")).toBeVisible();
  await expect(comprobante.getByText("Te falta pagar")).toBeVisible();
  const check = await copyLink(cliente);
  expect(check).toMatch(/\/comprobante\/#r=[0-9a-f]+\.[\w-]{43}$/);

  // Quien recibe el comprobante lo comprueba en vivo, sin sesión, y ve lo mínimo.
  const otro = await browser.newContext();
  const tercero = await otro.newPage();
  await tercero.goto(check);
  await expect(tercero.getByText("Válido. Este pago sí se recibió.")).toBeVisible();
  const visto = tercero.getByRole("article", { name: /Comprobante F-/ });
  await expect(visto).toContainText("$36.50");
  await expect(visto).toContainText(lupita.firstName);
  await expect(visto.getByText("Se aplicó a")).toHaveCount(0);
  await expect(visto.getByText("Quedó debiendo")).toHaveCount(0);
  await expect(visto.getByText("Abarrotes", { exact: true })).toHaveCount(0);

  // Un comprobante inventado: la misma página dice que puede ser falso.
  const fake = check.slice(0, -1) + (check.endsWith("A") ? "B" : "A");
  await tercero.goto("about:blank");
  await tercero.goto(fake);
  await expect(tercero.getByText("No encontramos este comprobante")).toBeVisible();
  await expect(tercero.getByText(/Puede ser falso/)).toBeVisible();
  await expect(tercero.getByText("Válido. Este pago sí se recibió.")).toHaveCount(0);

  await otro.close();
  await celular.close();
  await mostrador.context.close();
});

test("anular el enlace deja al cliente sin acceso al instante y el nuevo sí abre", async ({
  browser,
}) => {
  const lupita = await seedCustomer([["Tortillas", 6_000]]);
  const mostrador = await device(browser, "empleado");
  const viejo = await shareAccount(mostrador.page, lupita);

  const celular = await browser.newContext();
  const cliente = await celular.newPage();
  await cliente.goto(viejo);
  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();

  // El tendero anula el enlace desde la misma hoja.
  const sheet = mostrador.page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
  await sheet.getByRole("button", { name: "Cambiar por un enlace nuevo" }).click();
  await sheet.getByRole("button", { name: "Sí, cambiarlo por uno nuevo" }).click();
  await expect(mostrador.page.getByText("Enlace cambiado. Este es el nuevo.")).toBeVisible();
  const nuevo = await copyLink(mostrador.page);
  expect(nuevo).not.toBe(viejo);

  await cliente.reload();
  await expect(cliente.getByRole("heading", { name: "Este enlace no sirve" })).toBeVisible();
  await expect(cliente.getByText("Pide un enlace nuevo en la tienda.")).toBeVisible();
  await expect(cliente.getByText("Tortillas")).toHaveCount(0);

  await cliente.goto("about:blank");
  await cliente.goto(nuevo);
  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();

  // Desactivarlo también lo cierra; al activarlo vuelve el mismo enlace.
  await sheet.getByRole("button", { name: "Apagar su cuenta en el celular" }).click();
  await expect(sheet.getByText(/está apagada/)).toBeVisible();
  await cliente.reload();
  await expect(cliente.getByRole("heading", { name: "Este enlace no sirve" })).toBeVisible();
  await sheet.getByRole("button", { name: "Encender su cuenta en el celular" }).click();
  await expect(sheet.getByRole("img", { name: /Código de la cuenta de/ })).toBeVisible();
  await cliente.reload();
  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();

  // Un enlace sin token, o con un token inventado, responde lo mismo.
  for (const address of ["/mi-cuenta/", "/mi-cuenta/#t=abc.1.inventado"]) {
    await cliente.goto("about:blank");
    await cliente.goto(address);
    await expect(cliente.getByRole("heading", { name: "Este enlace no sirve" })).toBeVisible();
  }

  await celular.close();
  await mostrador.context.close();
});

test("la dueña apaga Mi cuenta para todo el negocio y cambia el abono mínimo", async ({
  browser,
}) => {
  const lupita = await seedCustomer([["Pan", 5_000]]);
  const mostrador = await device(browser, "empleado");
  const url = await shareAccount(mostrador.page, lupita);
  const oficina = await device(browser, "dueña");
  const celular = await browser.newContext();
  const cliente = await celular.newPage();

  await oficina.page.goto("/cuenta/");
  const apagador = oficina.page.getByRole("switch", { name: /Mi cuenta para clientes/ });
  await expect(apagador).toBeChecked();
  try {
    await apagador.uncheck();
    await expect(oficina.page.getByText("Ningún enlace de cliente abre.")).toBeVisible();
    await cliente.goto(url);
    await expect(cliente.getByRole("heading", { name: "Este enlace no sirve" })).toBeVisible();
  } finally {
    await apagador.check();
  }
  await expect(oficina.page.getByText(/Cada cliente ve su cuenta/)).toBeVisible();
  await cliente.reload();
  await expect(cliente.getByRole("heading", { name: `Hola, ${lupita.firstName}` })).toBeVisible();

  // El abono mínimo se cambia aquí y rige de inmediato en «Solo una parte».
  const minimo = oficina.page.getByLabel("Abono mínimo, en pesos");
  await expect(minimo).toHaveValue("10.00");
  try {
    await minimo.fill("20");
    await oficina.page.getByRole("button", { name: "Guardar abono mínimo de $20.00" }).click();
    await expect(oficina.page.getByText("Abono mínimo: $20.00")).toBeVisible();
    await openCustomer(oficina.page, lupita);
    await oficina.page.getByRole("button", { name: "Solo una parte" }).click();
    const parte = oficina.page.getByRole("dialog", { name: /Cobrar una parte/ });
    await expect(parte.getByText("Se le puede cobrar hasta")).toBeVisible();
    await oficina.page.keyboard.type("15");
    await expect(parte.getByRole("alert")).toContainText("El abono mínimo es de $20.00");
    await oficina.page.keyboard.press("Escape");
  } finally {
    await oficina.page.goto("/cuenta/");
    await oficina.page.getByLabel("Abono mínimo, en pesos").fill("10");
    await oficina.page.getByRole("button", { name: "Guardar abono mínimo de $10.00" }).click();
    await expect(oficina.page.getByText("Abono mínimo: $10.00")).toBeVisible();
  }

  // El empleado no ve los ajustes del negocio.
  await mostrador.page.goto("/cuenta/");
  await expect(mostrador.page.getByRole("heading", { name: "Ajustes", exact: true })).toBeVisible();
  await expect(mostrador.page.getByText("Ajustes del negocio")).toHaveCount(0);

  await celular.close();
  await oficina.context.close();
  await mostrador.context.close();
});
