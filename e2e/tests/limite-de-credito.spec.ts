import { expect, test, type Locator } from "@playwright/test";
import { account, accountLink, device, openCustomer, seedCustomer, setCreditLimit } from "./tienda";

/**
 * Límite de crédito por cliente: el empleado ve cuánto le queda y no puede
 * pasarlo; la dueña lo sube desde la misma hoja; el cliente lo ve en Mi cuenta.
 */

/** Toca las teclas del teclado de montos de la hoja. */
async function tap(hoja: Locator, keys: string): Promise<void> {
  const teclado = hoja.getByRole("group", { name: "Teclado de montos" });
  for (const key of keys) {
    await teclado.getByRole("button", { name: key === "<" ? "Borrar" : key, exact: true }).click();
  }
}

test("el empleado ve cuánto le queda al cliente y no puede pasar su límite", async ({ browser }) => {
  const lupita = await seedCustomer([["Abarrotes", 42_000]]);
  await setCreditLimit(lupita.id, 50_000);
  const { page } = await device(browser, "empleado");

  // En la libreta, la pastilla avisa que va arriba del 80 %.
  const fila = page.getByRole("link", { name: new RegExp(lupita.name) });
  await expect(fila).toContainText("Cerca del límite");

  await openCustomer(page, lupita);
  await expect(page.getByText("Cerca del límite: le quedan $80.00")).toBeVisible();
  await expect(page.getByText("Se le fía hasta $500.00. Le quedan $80.00.")).toBeVisible();
  // El límite lo fija la dueña: el empleado no tiene el botón.
  await expect(page.getByRole("button", { name: /su límite/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Anotar fiado" }).click();
  const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
  await expect(hoja.getByRole("status")).toHaveText("Le quedan $80.00");
  await tap(hoja, "50");
  await expect(hoja.getByRole("status")).toHaveText("Le quedan $30.00");
  await tap(hoja, "0");
  await expect(hoja.getByRole("status")).toHaveText("Pasa el límite. Le quedan $80.00");
  await expect(hoja.getByRole("button", { name: /^Anotar \$500\.00/ })).toBeDisabled();
  await expect(hoja.getByRole("button", { name: "Subir el límite" })).toHaveCount(0);

  // Justo lo que le queda sí cabe.
  await tap(hoja, "<<<80");
  await hoja.getByRole("button", { name: /^Anotar \$80\.00/ }).click();
  await expect(page.getByText("En su límite: le quedan $0.00")).toBeVisible();
  expect((await account(lupita.id)).customer.balanceCents).toBe(50_000);
});

test("la dueña sube el límite desde Anotar fiado y la nota pasa", async ({ browser }) => {
  const lupita = await seedCustomer([["Abarrotes", 45_000]]);
  await setCreditLimit(lupita.id, 50_000);
  const { page } = await device(browser, "dueña");

  await openCustomer(page, lupita);
  await page.getByRole("button", { name: "Anotar fiado" }).click();
  const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
  await tap(hoja, "120");
  await expect(hoja.getByRole("status")).toHaveText("Pasa el límite. Le quedan $50.00");
  await hoja.getByRole("button", { name: "Subir el límite" }).click();

  const limite = page.getByRole("dialog", { name: `Límite de crédito de ${lupita.firstName}` });
  await limite.getByLabel("Límite, en pesos").fill("700");
  await limite.getByRole("button", { name: "Guardar límite de $700.00" }).click();

  await expect(hoja.getByRole("status")).toHaveText("Le quedan $130.00");
  await hoja.getByRole("button", { name: /^Anotar \$120\.00/ }).click();
  await expect(page.getByText("Se le fía hasta $700.00. Le quedan $130.00.")).toBeVisible();

  // Y lo quita desde la cuenta del cliente.
  await page.getByRole("button", { name: "Cambiar su límite" }).click();
  await limite.getByRole("button", { name: "Quitar el límite" }).click();
  await expect(page.getByText("Sin límite. Fíjalo para que nadie le fíe de más.")).toBeVisible();
});

test("el cliente ve su límite y lo disponible en Mi cuenta", async ({ browser }) => {
  const lupita = await seedCustomer([["Abarrotes", 12_000]]);
  await setCreditLimit(lupita.id, 50_000);
  const celular = await browser.newContext();
  const cliente = await celular.newPage();

  await cliente.goto(await accountLink(lupita.id));

  await expect(
    cliente.getByText("Tu límite de crédito es de $500.00. Te quedan $380.00 disponibles."),
  ).toBeVisible();
});
