import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { account, accountLink, device, openCustomer, receiptsOf, seedCustomer } from "./tienda";

/**
 * Notas en duda, con dos navegadores: el celular del cliente, sin sesión y solo
 * con su enlace, y un dispositivo de la tienda. El cliente dice que no reconoce
 * una nota; la tienda recibe el aviso, la nota deja de entrar en cobros y la
 * tienda la resuelve. También «Se pagó por fuera», que no es un pago.
 */

/** El verificador de saldos sobre la tabla local: falla si algo no cuadra. */
function checkBalances(): void {
  execFileSync(process.execPath, ["scripts/py.mjs", "-m", "fiado_local.invariant"], {
    cwd: path.resolve(__dirname, "..", ".."),
    stdio: "pipe",
  });
}

async function phoneOf(browser: Browser, customerId: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(await accountLink(customerId));
  await expect(page.getByRole("heading", { name: /^Hola, / })).toBeVisible();
  return page;
}

async function dispute(page: Page, concept: string, reason: string): Promise<void> {
  await page.getByRole("button", { name: `No la reconozco: nota ${concept}` }).click();
  const ask = page.getByRole("group", { name: `¿Por qué no reconoces la nota ${concept}?` });
  await ask.getByRole("button", { name: reason }).click();
  await expect(page.getByText(`En duda · ${reason}`)).toBeVisible();
}

test("el cliente no reconoce una nota, la tienda recibe el aviso y decide que sí es suya", async ({
  browser,
}) => {
  const lupita = await seedCustomer([
    ["Pan y leche", 9_000],
    ["Refrescos", 4_500],
  ]);
  const mostrador = await device(browser, "empleado");
  const cliente = await phoneOf(browser, lupita.id);

  // El cliente pregunta primero y puede arrepentirse sin que pase nada.
  await cliente.getByRole("button", { name: "No la reconozco: nota Pan y leche" }).click();
  await cliente.getByRole("button", { name: "No, regresar" }).click();
  expect((await account(lupita.id)).customer.availableCents).toBe(13_500);

  await dispute(cliente, "Pan y leche", "No fui yo");
  const notas = cliente.getByRole("region", { name: "Tus notas" });
  await expect(notas.getByText("En duda: $90.00.")).toBeVisible();
  await expect(notas.getByText("Ya avisamos a la tienda.")).toBeVisible();
  // La otra nota sigue siendo suya de pagar.
  await expect(cliente.getByRole("button", { name: "Pagar desde mi celular" })).toBeVisible();

  // La tienda: aviso de mostrador, que no se parece al de un pago, y la sección en la Libreta.
  const aviso = mostrador.page.getByRole("link", {
    name: new RegExp(`${lupita.firstName} no reconoce una nota de \\$90\\.00`),
  });
  await expect(aviso).toBeVisible();
  await expect(mostrador.page.getByText(new RegExp(`${lupita.firstName} pagó`))).toHaveCount(0);
  const dudas = mostrador.page.getByRole("region", { name: "Notas en duda" });
  await expect(dudas.getByRole("link", { name: new RegExp(lupita.name) })).toContainText(
    "Dice que no fue",
  );
  // El empleado ve cuántas, no la suma de varios clientes.
  await expect(dudas.getByText(/^\d+ notas?$/)).toBeVisible();

  await aviso.click();
  await expect(mostrador.page).toHaveURL(new RegExp(`/cliente/\\?id=${lupita.id}`));
  await expect(mostrador.page.getByText("En duda: $90.00.")).toBeVisible();
  // Lo que se puede cobrar ya no incluye la nota en duda, ni se puede elegir.
  await expect(mostrador.page.getByRole("button", { name: "Cobrar todo: $45.00" })).toBeVisible();
  await expect(mostrador.page.getByRole("checkbox")).toHaveCount(1);
  const estado = await account(lupita.id);
  expect(estado.customer).toMatchObject({ balanceCents: 13_500, availableCents: 4_500 });
  checkBalances();

  // «Sí es suya»: la nota vuelve a ser cobrable.
  await mostrador.page
    .getByRole("button", { name: "Resolver la duda de la nota Pan y leche" })
    .click();
  const hoja = mostrador.page.getByRole("dialog", { name: "Nota en duda" });
  await expect(hoja.getByText("solo puede hacerlo el dueño")).toBeVisible();
  await expect(hoja.getByRole("button", { name: "Cancelar la nota" })).toHaveCount(0);
  await hoja.getByRole("button", { name: "Sí es suya: mantener la nota" }).click();
  await expect(mostrador.page.getByRole("button", { name: "Cobrar todo: $135.00" })).toBeVisible();
  await expect(mostrador.page.getByText("Estuvo en duda: se revisó y sí es suya")).toBeVisible();
  checkBalances();

  // El cliente ve el resultado y ya no puede volver a marcarla.
  await cliente.reload();
  await expect(cliente.getByText("La tienda la revisó: se mantiene")).toBeVisible();
  await expect(cliente.getByRole("button", { name: "No la reconozco: nota Pan y leche" })).toHaveCount(0);
  await expect(cliente.getByRole("button", { name: "No la reconozco: nota Refrescos" })).toBeVisible();
  await expect(cliente.getByText("En duda: $")).toHaveCount(0);
});

test("el cliente quita su duda; la dueña cancela una nota en duda y cierra otra como pagada por fuera", async ({
  browser,
}) => {
  const lupita = await seedCustomer([
    ["Garrafón", 4_400],
    ["Tortillas", 2_600],
  ]);
  const cliente = await phoneOf(browser, lupita.id);

  await dispute(cliente, "Garrafón", "Ya la pagué");
  await cliente.getByRole("button", { name: "Quitar la duda de la nota Garrafón" }).click();
  await expect(cliente.getByRole("button", { name: "No la reconozco: nota Garrafón" })).toBeVisible();
  expect((await account(lupita.id)).customer.availableCents).toBe(7_000);

  await dispute(cliente, "Tortillas", "El monto no es");
  // Todo lo demás sigue pagable; con todo en duda no habría botón de pagar.
  await dispute(cliente, "Garrafón", "Ya la pagué");
  await expect(cliente.getByRole("button", { name: "Pagar desde mi celular" })).toHaveCount(0);
  await expect(cliente.getByText("Lo que debes está en duda.")).toBeVisible();
  await cliente.getByRole("button", { name: "Quitar la duda de la nota Garrafón" }).click();
  await expect(cliente.getByRole("button", { name: "Pagar desde mi celular" })).toBeVisible();
  checkBalances();

  const tienda = await device(browser, "dueña");
  await openCustomer(tienda.page, lupita);
  await tienda.page.getByRole("button", { name: "Resolver la duda de la nota Tortillas" }).click();
  const hoja = tienda.page.getByRole("dialog", { name: "Nota en duda" });
  // Sin pagos, el botón dice lo que hace: cancelar. Y pide confirmar.
  await hoja.getByRole("button", { name: "Cancelar la nota", exact: true }).click();
  await hoja.getByRole("button", { name: "Cancelar la nota de $26.00" }).click();
  await expect(tienda.page.getByText("En duda: $")).toHaveCount(0);
  await expect(tienda.page.getByRole("button", { name: "Cobrar todo: $44.00" })).toBeVisible();

  // «Se pagó por fuera»: acción secundaria de la nota. No es un pago.
  await tienda.page.getByRole("button", { name: "Se pagó por fuera la nota Garrafón" }).click();
  const fuera = tienda.page.getByRole("dialog", { name: "¿Se pagó por fuera?" });
  await expect(fuera.getByText("No es un pago")).toBeVisible();
  await fuera.getByRole("button", { name: "Cerrar la nota: $44.00 por fuera" }).click();
  await expect(tienda.page.getByText("Al corriente")).toBeVisible();
  const historial = tienda.page.getByRole("region", { name: "Historial" });
  await expect(historial.getByText("Se pagó por fuera")).toBeVisible();
  await expect(historial.getByText("Cancelado")).toBeVisible();
  await expect(tienda.page.getByText(new RegExp(`${lupita.firstName} pagó`))).toHaveCount(0);

  const final = await account(lupita.id);
  expect(final.customer).toMatchObject({ balanceCents: 0, availableCents: 0 });
  expect(final.debts.map((debt) => debt.status).sort()).toEqual(["CANCELLED", "FORGIVEN"]);
  expect((await receiptsOf(lupita.id)).receipts).toEqual([]);
  checkBalances();

  await cliente.reload();
  await expect(cliente.getByText("No debes nada")).toBeVisible();
  await expect(cliente.getByText("No tienes notas por pagar")).toBeVisible();
});
