import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { account, device, openCustomer, seedCustomer } from "./tienda";

/**
 * «Mandar el cobro a su celular» viaja por la red real de CoDi: un número mal
 * capturado es el celular de otra persona. Antes de enviar se confirma a qué
 * número sale, con lo que cada quien puede ver según el aviso de privacidad.
 */
test("la dueña confirma el número completo antes de mandar el cobro", async ({ browser }) => {
  const customer = await seedCustomer([["Abarrotes", 6_000]]);
  const { context, page } = await device(browser, "dueña");
  await openCustomer(page, customer);

  await page.getByRole("button", { name: "Cobrar todo: $60.00" }).click();
  const sheet = page.getByRole("dialog", { name: `Cobrar a ${customer.firstName}` });
  await sheet.getByRole("button", { name: "Mandar el cobro a su celular" }).click();

  // El número completo, como se dicta, y la pregunta con el nombre del cliente.
  const phone = customer.phone;
  const spoken = `${phone.slice(0, 2)} ${phone.slice(2, 6)} ${phone.slice(6)}`;
  await expect(sheet.getByText("Se enviará a", { exact: true })).toBeVisible();
  await expect(sheet.getByText(spoken, { exact: true })).toBeVisible();
  await expect(sheet.getByText(`¿Es el celular de ${customer.firstName}?`)).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect.soft(violations.map((violation) => violation.id)).toEqual([]);
  // Todavía no sale nada.
  expect((await account(customer.id)).pendingCharges).toHaveLength(0);

  // «No» regresa a elegir cómo cobrar, sin crear el cobro.
  await sheet.getByRole("button", { name: "No, regresar" }).click();
  await expect(sheet.getByRole("button", { name: "Cobrar $60.00 con código" })).toBeVisible();
  expect((await account(customer.id)).pendingCharges).toHaveLength(0);

  // Con el «sí» explícito se manda una sola vez, aunque se toque dos veces.
  await sheet.getByRole("button", { name: "Mandar el cobro a su celular" }).click();
  await sheet.getByRole("button", { name: "Sí, mandar el cobro" }).dblclick();
  await expect(page.getByText("El cobro ya está en su celular")).toBeVisible();
  expect((await account(customer.id)).pendingCharges).toHaveLength(1);

  await context.close();
});

test("el empleado confirma con los últimos 4 dígitos y nunca ve el número completo", async ({
  browser,
}) => {
  const customer = await seedCustomer([["Refrescos", 4_500]]);
  const { context, page } = await device(browser, "empleado");
  await openCustomer(page, customer);

  await page.getByRole("button", { name: "Cobrar todo: $45.00" }).click();
  const sheet = page.getByRole("dialog", { name: `Cobrar a ${customer.firstName}` });
  await sheet.getByRole("button", { name: "Mandar el cobro a su celular" }).click();

  await expect(sheet.getByText("Se enviará al celular que termina en")).toBeVisible();
  await expect(sheet.getByText(customer.phone.slice(-4), { exact: true })).toBeVisible();
  await expect(sheet.getByText(`¿Es el de ${customer.firstName}?`)).toBeVisible();
  await expect(sheet.getByText(/Pregúntale a .* los últimos 4 dígitos/)).toBeVisible();
  // Ni a la vista ni en el HTML: la API no le manda el número completo.
  expect(await page.content()).not.toContain(customer.phone);
  expect(await page.content()).not.toContain(customer.phone.slice(0, 6));

  await sheet.getByRole("button", { name: "Sí, mandar el cobro" }).click();
  await expect(page.getByText("El cobro ya está en su celular")).toBeVisible();
  expect((await account(customer.id)).pendingCharges).toHaveLength(1);

  await context.close();
});
