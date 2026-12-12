import { expect, test } from "@playwright/test";
import {
  account,
  chargeIdOf,
  device,
  openCustomer,
  payWithSimulator,
  seedCustomer,
} from "./tienda";

/**
 * Recorrido B (lado de la tienda): abono en el mostrador.
 *
 * Dos navegadores con sesión propia: el empleado cobra en el mostrador y la
 * dueña mira la misma cuenta desde otro dispositivo. El pago lo confirma el
 * simulador de pey con un aviso firmado. El comprobante se recorre en
 * comprobantes.spec.ts; el navegador del cliente entra en el PR de Mi cuenta.
 */
test("un abono de $100 baja la nota más vieja y las dos pantallas lo ven sin recargar", async ({
  browser,
}) => {
  const customer = await seedCustomer([
    ["Abarrotes", 8_000],
    ["Refrescos", 12_000],
  ]);
  const mostrador = await device(browser, "empleado");
  const oficina = await device(browser, "dueña");

  // El empleado ve cuánto debe el cliente y cobra solo una parte, con el teclado.
  await openCustomer(mostrador.page, customer);
  await expect(mostrador.page.getByText("$200.00").first()).toBeVisible();
  await mostrador.page.getByRole("button", { name: "Solo una parte" }).click();
  const sheet = mostrador.page.getByRole("dialog", { name: /Cobrar una parte/ });
  await expect(sheet.getByText("Se le puede cobrar hasta")).toBeVisible();
  for (const key of ["1", "0", "0"]) {
    await sheet.getByRole("group", { name: "Teclado de montos" }).getByRole("button", { name: key, exact: true }).click();
  }
  await expect(sheet.getByText("Quedará debiendo")).toContainText("$100.00");
  await sheet.getByRole("button", { name: "Cobrar $100.00" }).click();
  await mostrador.page.getByRole("button", { name: "Cobrar $100.00 con código" }).click();

  await expect(mostrador.page).toHaveURL(/\/cobro\/\?id=/);
  await expect(mostrador.page.getByText("Abono a pagar")).toBeVisible();
  await expect(mostrador.page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  const chargeId = chargeIdOf(mostrador.page);

  // Apartar no baja el saldo, pero esos $100 ya no pueden entrar en otro cobro.
  let state = await account(customer.id);
  expect(state.customer).toMatchObject({
    balanceCents: 20_000,
    reservedCents: 10_000,
    availableCents: 10_000,
  });

  // La dueña, en otro dispositivo, ve el cobro en curso.
  await openCustomer(oficina.page, customer);
  await expect(oficina.page.getByRole("heading", { name: "En cobro" })).toBeVisible();
  await expect(oficina.page.getByText("En cobro: $80.00")).toBeVisible();
  await expect(oficina.page.getByText("En cobro: $20.00")).toBeVisible();

  // El cliente paga desde su banco: pey confirma con su aviso firmado.
  payWithSimulator(chargeId);

  // Ninguna de las dos pantallas se recarga.
  await expect(mostrador.page.getByRole("heading", { name: "Pagado" })).toBeVisible();
  await expect(mostrador.page.getByText("Su abono ya bajó de su cuenta.")).toBeVisible();
  await expect(oficina.page.getByText(new RegExp(customer.firstName)).last()).toBeVisible();
  await expect(oficina.page.getByRole("heading", { name: "En cobro" })).toBeHidden();
  await expect(oficina.page.getByText("de $120.00")).toBeVisible();

  // La nota más vieja quedó pagada y a la otra le faltan $100.
  state = await account(customer.id);
  expect(state.customer).toMatchObject({ balanceCents: 10_000, reservedCents: 0 });
  const [old, recent] = customer.debtIds.map((id) => state.debts.find((debt) => debt.id === id));
  expect(old).toMatchObject({ status: "PAID", paidCents: 8_000 });
  expect(recent).toMatchObject({ status: "OPEN", paidCents: 2_000, remainingCents: 10_000 });

  // Solo la dueña puede perdonar el resto de una nota con pago parcial.
  await mostrador.page.getByRole("link", { name: "Listo, volver a la cuenta" }).click();
  await expect(mostrador.page.getByRole("button", { name: "Solo una parte" })).toBeVisible();
  await expect(mostrador.page.getByRole("button", { name: /Perdonar el resto/ })).toHaveCount(0);
  await oficina.page.getByRole("button", { name: /Perdonar el resto de la nota Refrescos/ }).click();
  await oficina.page.getByRole("button", { name: "Perdonar $100.00" }).click();
  await expect(oficina.page.getByText("Al corriente")).toBeVisible();
  await expect(oficina.page.getByText("Pagó $20.00, se perdonó el resto")).toBeVisible();
  state = await account(customer.id);
  expect(state.customer).toMatchObject({ balanceCents: 0, reservedCents: 0 });

  await mostrador.context.close();
  await oficina.context.close();
});

test("cancelar un cobro suelta lo apartado y el abono se puede teclear sin tocar la pantalla", async ({
  browser,
}) => {
  const customer = await seedCustomer([["Tortillas", 6_000]]);
  const { context, page } = await device(browser, "empleado");

  await openCustomer(page, customer);
  await page.getByRole("button", { name: "Solo una parte" }).click();
  const sheet = page.getByRole("dialog", { name: /Cobrar una parte/ });

  // Con teclado físico: menos del mínimo, más de lo disponible y un monto válido.
  await page.keyboard.type("5");
  await expect(sheet.getByRole("alert")).toContainText("El abono mínimo es de $10.00");
  await expect(sheet.getByRole("button", { name: "Cobrar una parte" })).toBeDisabled();
  await page.keyboard.type("00");
  await expect(sheet.getByRole("alert")).toContainText("Es más de lo que se le puede cobrar ahora");
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type("25.50");
  await page.keyboard.press("Tab");
  await sheet.getByRole("button", { name: "Cobrar $25.50" }).press("Enter");
  await page.getByRole("button", { name: "Mandar el cobro a su celular" }).click();
  // Antes de salir a la red de CoDi se confirma a qué número va.
  await page.getByRole("button", { name: "Sí, mandar el cobro" }).click();

  await expect(page.getByText("El cobro ya está en su celular")).toBeVisible();
  expect((await account(customer.id)).customer.availableCents).toBe(3_450);

  await page.getByRole("button", { name: "Cancelar este cobro" }).click();
  await expect(page.getByRole("heading", { name: "El cobro se canceló" })).toBeVisible();
  const state = await account(customer.id);
  expect(state.customer).toMatchObject({ balanceCents: 6_000, availableCents: 6_000 });
  expect(state.pendingCharges).toEqual([]);

  await context.close();
});

test("15 y la tecla de centavos, sin escribirlos, anota y cobra $15.00", async ({ browser }) => {
  const customer = await seedCustomer([["Abarrotes", 6_000]]);
  const { context, page } = await device(browser, "empleado");
  await openCustomer(page, customer);

  // Anotar fiado: 1, 5, «centavos».
  await page.getByRole("button", { name: "Anotar fiado", exact: true }).click();
  const nota = page.getByRole("dialog", { name: "Anotar fiado" });
  const teclado = nota.getByRole("group", { name: "Teclado de montos" });
  await teclado.getByRole("button", { name: "1", exact: true }).click();
  await teclado.getByRole("button", { name: "5", exact: true }).click();
  await teclado.getByRole("button", { name: "Escribir centavos" }).click();
  await expect(teclado.getByRole("button", { name: "Escribir centavos" })).toHaveAttribute("aria-pressed", "true");
  await expect(nota.getByText("Monto: 15 pesos, escribe los centavos")).toBeAttached();
  await expect(nota.getByText("Quedará debiendo")).toContainText("$75.00");
  // El concepto es opcional y «Otro» está a la vista: sin elegir nada también se anota.
  await expect(nota.getByRole("button", { name: "Otro", exact: true })).toBeInViewport();
  await nota.getByRole("button", { name: "Pan", exact: true }).click();
  await expect(nota.getByRole("button", { name: "Anotar $15.00 de Pan" })).toBeEnabled();
  await nota.getByRole("button", { name: "Pan", exact: true }).click();
  await nota.getByRole("button", { name: "Anotar $15.00", exact: true }).click();
  await expect(nota).toBeHidden();
  await expect.poll(async () => (await account(customer.id)).customer.balanceCents).toBe(7_500);

  // Cobrar una parte: lo mismo vale en la otra hoja con teclado.
  await page.getByRole("button", { name: "Solo una parte" }).click();
  const abono = page.getByRole("dialog", { name: /Cobrar una parte/ });
  const teclas = abono.getByRole("group", { name: "Teclado de montos" });
  await teclas.getByRole("button", { name: "1", exact: true }).click();
  await teclas.getByRole("button", { name: "5", exact: true }).click();
  await teclas.getByRole("button", { name: "Escribir centavos" }).click();
  await expect(abono.getByText("Quedará debiendo")).toContainText("$60.00");
  await expect(abono.getByRole("button", { name: "Cobrar $15.00" })).toBeEnabled();

  await context.close();
});
