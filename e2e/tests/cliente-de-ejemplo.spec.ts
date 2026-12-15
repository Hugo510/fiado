import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  account,
  device,
  openCustomer,
  pastThursdayAndFriday,
  resetClock,
  resetTable,
  seedCustomer,
  setClock,
} from "./tienda";

/**
 * Los clientes de ejemplo de la siembra tienen celulares ficticios (55 0000 01xx).
 * A ninguno se le manda una solicitud de cobro: el botón sigue ahí, pero explica
 * por qué no sale y ofrece agregar a un cliente con un número propio. El cobro
 * con código no cambia. El servidor tiene el mismo candado.
 */

const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;
const MENSAJE =
  "Es un cliente de ejemplo con número ficticio. Para probar el cobro al celular, agrégate como cliente con tu propio número.";

async function esperaElAviso(page: Page, hoja: Locator): Promise<void> {
  await expect(hoja.getByText(MENSAJE, { exact: true })).toBeVisible();
  await expect(hoja.getByRole("button", { name: "Agregar cliente" })).toBeVisible();
  // No se llega a confirmar ningún número.
  await expect(hoja.getByRole("button", { name: "Sí, mandar el cobro" })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect.soft(violations.map((violation) => violation.id)).toEqual([]);
}

test("desde la cuenta de un cliente de ejemplo el cobro al celular no sale y ofrece agregar cliente", async ({
  browser,
}) => {
  const ejemplo = await seedCustomer([["Abarrotes", 6_000]], { phone: "5500000142" });
  const { context, page } = await device(browser, "empleado");
  await openCustomer(page, ejemplo);

  await page.getByRole("button", { name: "Cobrar todo: $60.00" }).click();
  const hoja = page.getByRole("dialog", { name: `Cobrar a ${ejemplo.firstName}` });
  // El botón se queda; al tocarlo explica por qué no sale.
  await hoja.getByRole("button", { name: "Mandar el cobro a su celular" }).click();
  await esperaElAviso(page, hoja);
  expect((await account(ejemplo.id)).pendingCharges).toHaveLength(0);

  // «Regresar» vuelve a elegir cómo cobrar: el código sigue disponible.
  await hoja.getByRole("button", { name: "Regresar" }).click();
  await expect(hoja.getByRole("button", { name: "Cobrar $60.00 con código" })).toBeVisible();

  // El candado está en el servidor: pedirlo directo a la API tampoco manda nada.
  const directo = await fetch(`${API}/api/charges`, {
    method: "POST",
    headers: { authorization: "Bearer dev-owner", "content-type": "application/json" },
    body: JSON.stringify({ customerId: ejemplo.id, amountCents: 6_000, channel: "PUSH" }),
  });
  expect(directo.status).toBe(409);
  expect(await directo.json()).toMatchObject({ code: "EXAMPLE_PHONE", message: MENSAJE });
  expect((await account(ejemplo.id)).pendingCharges).toHaveLength(0);

  // «Agregar cliente» lleva a la libreta con la hoja de cliente nuevo abierta.
  await hoja.getByRole("button", { name: "Mandar el cobro a su celular" }).click();
  await hoja.getByRole("button", { name: "Agregar cliente" }).click();
  await expect(page.getByRole("dialog", { name: "Nuevo cliente" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  // El cobro con código no cambia.
  await openCustomer(page, ejemplo);
  await page.getByRole("button", { name: "Cobrar todo: $60.00" }).click();
  await hoja.getByRole("button", { name: "Cobrar $60.00 con código" }).click();
  await expect(page).toHaveURL(/\/cobro\/\?id=/);
  expect((await account(ejemplo.id)).pendingCharges).toHaveLength(1);

  await context.close();
});

test.describe("en «Hoy cobran»", () => {
  const { thursday, friday } = pastThursdayAndFriday();

  test.beforeEach(() => {
    resetTable();
    setClock(`${thursday} 12:00`);
  });
  test.afterEach(() => resetClock());

  test("«Mandar el cobro ahora» a un cliente de ejemplo muestra el aviso y no manda nada", async ({
    browser,
  }) => {
    const ejemplo = await seedCustomer([["Refrescos", 4_500]], { phone: "5500000143" });
    // Le toca los viernes, sin cobro automático: como queda Chela en la siembra.
    const fijado = await fetch(`${API}/api/customers/${ejemplo.id}/payday`, {
      method: "PUT",
      headers: { authorization: "Bearer dev-owner", "content-type": "application/json" },
      body: JSON.stringify({ frequency: "WEEKLY", day: 5, autoPush: false }),
    });
    expect(fijado.ok).toBe(true);
    setClock(`${friday} 12:00`);

    const { context, page } = await device(browser, "dueña");
    const hoy = page.getByRole("region", { name: "Hoy cobran" });
    await expect(hoy).toContainText(ejemplo.name);

    // El cobro de un toque, desde la fila.
    await hoy
      .getByRole("button", { name: `Mandarle el cobro a ${ejemplo.firstName}: $45.00` })
      .click();
    const rapida = page.getByRole("dialog", { name: `Cobrar a ${ejemplo.firstName}` });
    await esperaElAviso(page, rapida);
    await rapida.getByRole("button", { name: "Regresar" }).click();
    await expect(rapida).toBeHidden();

    // Y desde la hoja del cliente en «Hoy cobran».
    await hoy.getByRole("button", { name: new RegExp(`^${ejemplo.name}`) }).click();
    const hoja = page.getByRole("dialog", { name: `Hoy cobra ${ejemplo.firstName}` });
    await hoja.getByRole("button", { name: "Mandar el cobro de $45.00 ahora" }).click();
    await esperaElAviso(page, hoja);
    expect((await account(ejemplo.id)).pendingCharges).toHaveLength(0);

    // El servidor responde igual si alguien lo pide directo.
    const directo = await fetch(`${API}/api/customers/${ejemplo.id}/payday/push`, {
      method: "POST",
      headers: { authorization: "Bearer dev-owner", "content-type": "application/json" },
      body: "{}",
    });
    expect(directo.status).toBe(409);
    expect((await directo.json()).code).toBe("EXAMPLE_PHONE");

    // «Agregar cliente» abre la hoja de cliente nuevo ahí mismo, en la libreta.
    await hoja.getByRole("button", { name: "Agregar cliente" }).click();
    await expect(page.getByRole("dialog", { name: "Nuevo cliente" })).toBeVisible();
    // Sigue apareciendo en «Hoy cobran», sin cobro.
    await expect(hoy).toContainText(ejemplo.name);
    expect((await account(ejemplo.id)).pendingCharges).toHaveLength(0);

    await context.close();
  });
});
