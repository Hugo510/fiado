import { expect, test } from "@playwright/test";
import {
  account,
  chargeIdOf,
  device,
  openCustomer,
  payLateWithSimulator,
  payWithSimulator,
  receiptsOf,
  seedCustomer,
} from "./tienda";

/**
 * Recorridos B y E, lado de la tienda: el abono deja un comprobante con folio
 * y la dueña lo comprueba desde otro dispositivo tecleando ese folio.
 *
 * El navegador del cliente (Mi cuenta, compartir el comprobante y la página
 * pública de comprobación) entra en el PR de Mi cuenta.
 */
test("un abono deja un comprobante con folio que la dueña comprueba en el corte", async ({
  browser,
}) => {
  const customer = await seedCustomer([
    ["Pan", 5_000],
    ["Leche", 3_000],
  ]);
  const mostrador = await device(browser, "empleado");
  const oficina = await device(browser, "dueña");

  await openCustomer(mostrador.page, customer);
  await mostrador.page.getByRole("button", { name: "Solo una parte" }).click();
  const sheet = mostrador.page.getByRole("dialog", { name: /Cobrar una parte/ });
  await expect(sheet.getByText("Se le puede cobrar hasta")).toBeVisible();
  await mostrador.page.keyboard.type("36.50");
  await sheet.getByRole("button", { name: "Cobrar $36.50" }).click();
  await mostrador.page.getByRole("button", { name: "Cobrar $36.50 con código" }).click();
  await expect(mostrador.page).toHaveURL(/\/cobro\/\?id=/);
  await expect(mostrador.page.getByRole("img", { name: /Código QR/ })).toBeVisible();

  payWithSimulator(chargeIdOf(mostrador.page));

  // El cobro pagado lleva a su comprobante, sin recargar.
  await expect(mostrador.page.getByRole("heading", { name: "Pagado" })).toBeVisible();
  await mostrador.page.getByRole("link", { name: "Ver el comprobante" }).click();
  const card = mostrador.page.getByRole("article", { name: /Comprobante F-/ });
  await expect(card).toBeVisible();
  await expect(card.getByText("Pago confirmado por CoDi")).toBeVisible();
  await expect(card.getByText("$36.50").first()).toBeVisible();
  await expect(card.getByText("Pan")).toBeVisible();
  await expect(card.getByText("Quedó debiendo")).toBeVisible();
  await expect(card.getByText("$43.50")).toBeVisible();
  await expect(card.getByText(customer.firstName)).toBeVisible();

  const { receipts } = await receiptsOf(customer.id);
  expect(receipts).toHaveLength(1);
  const { folio } = receipts[0];
  expect(folio).toMatch(/^F-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  await expect(card.getByText(folio)).toBeVisible();

  // La dueña ve el comprobante en la cuenta del cliente...
  await openCustomer(oficina.page, customer);
  await expect(oficina.page.getByRole("heading", { name: "Comprobantes" })).toBeVisible();
  await expect(oficina.page.getByRole("link", { name: new RegExp(`Abono · ${folio}`) })).toBeVisible();

  // ...y lo comprueba en el corte tecleando el folio, en minúsculas y sin guiones.
  await oficina.page.goto("/corte/");
  const field = oficina.page.getByLabel("Folio del comprobante");
  await field.fill(folio.replaceAll("-", "").toLowerCase());
  await expect(field).toHaveValue(folio);
  await oficina.page.getByRole("button", { name: `Comprobar ${folio}` }).click();
  await expect(oficina.page.getByText("Válido. Este pago sí se recibió.")).toBeVisible();
  await expect(
    oficina.page.getByRole("article", { name: `Comprobante ${folio}` }).getByText("$36.50").first(),
  ).toBeVisible();

  // Un folio inventado no existe: puede ser falso.
  await field.fill("F-ZZZZ-ZZZZ");
  await oficina.page.getByRole("button", { name: "Comprobar F-ZZZZ-ZZZZ" }).click();
  await expect(oficina.page.getByText("No encontramos este comprobante")).toBeVisible();
  await expect(oficina.page.getByText(/Puede ser falso/)).toBeVisible();
  await expect(oficina.page.getByText("Válido. Este pago sí se recibió.")).toBeHidden();

  await mostrador.context.close();
  await oficina.context.close();
});

test("un pago que llega después de cancelar el cobro baja la deuda y queda fuera de tiempo", async ({
  browser,
}) => {
  const customer = await seedCustomer([["Huevo", 6_000]]);
  const mostrador = await device(browser, "empleado");
  const oficina = await device(browser, "dueña");

  await openCustomer(mostrador.page, customer);
  await mostrador.page.getByRole("button", { name: "Cobrar todo: $60.00" }).click();
  await mostrador.page.getByRole("button", { name: "Cobrar $60.00 con código" }).click();
  await expect(mostrador.page).toHaveURL(/\/cobro\/\?id=/);
  const chargeId = chargeIdOf(mostrador.page);
  await mostrador.page.getByRole("button", { name: "Cancelar este cobro" }).click();
  await expect(mostrador.page.getByRole("heading", { name: "El cobro se canceló" })).toBeVisible();

  // La dueña tiene abierta la cuenta: sigue debiendo y no hay comprobantes.
  await openCustomer(oficina.page, customer);
  await expect(oficina.page.getByRole("heading", { name: "Comprobantes" })).toHaveCount(0);

  // El cliente pagó de todos modos con el código que ya tenía.
  payLateWithSimulator(chargeId);

  await expect(oficina.page.getByText("Al corriente")).toBeVisible();
  const row = oficina.page.getByRole("link", { name: /Pago · F-/ });
  await expect(row).toContainText("fuera de tiempo");
  await row.click();
  await expect(oficina.page.getByText(/Recibido fuera de tiempo/)).toBeVisible();

  const state = await account(customer.id);
  expect(state.customer).toMatchObject({ balanceCents: 0, reservedCents: 0 });
  const { receipts } = await receiptsOf(customer.id);
  expect(receipts).toMatchObject([{ amountCents: 6_000, late: true, appliedAs: "LATE" }]);

  await mostrador.context.close();
  await oficina.context.close();
});

test("el aviso de mostrador no tapa el comprobante del pago que se acaba de cobrar", async ({
  browser,
}) => {
  const lupita = await seedCustomer([["Abarrotes", 15_000]]);
  const { context, page } = await device(browser, "dueña");
  // El aviso dice «Lupita Ficticia pagó $150.00»; la pantalla del cobro, «ya pagó».
  const aviso = page.getByText(new RegExp(`${lupita.name} pagó`));

  await openCustomer(page, lupita);
  await page.getByRole("button", { name: /Cobrar todo/ }).click();
  await page.getByRole("button", { name: /con código/ }).click();
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
  // El aviso llega con las novedades del mostrador y dura unos segundos: se
  // espera a que este dispositivo lo reciba antes de cambiar de pantalla.
  const chargeId = chargeIdOf(page);
  const noticed = page.waitForResponse(
    async (response) =>
      response.url().includes("/api/events") && (await response.text()).includes(chargeId),
  );
  payWithSimulator(chargeId);
  await noticed;
  await expect(page.getByRole("heading", { name: "Pagado" })).toBeVisible();
  await expect(aviso).toHaveCount(0);

  // Del cobro a su comprobante: la pantalla ya dice que se pagó, el aviso sobra.
  // La falla salía con el aviso ya recibido y en pantalla desde hace un momento.
  await page.waitForTimeout(3_000);
  await page.getByRole("link", { name: "Ver el comprobante" }).click();
  await expect(page.getByRole("article", { name: /Comprobante F-/ })).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(aviso).toHaveCount(0);

  // Mientras dura, en cualquier otra pantalla sí sale.
  await page.getByRole("link", { name: /Ver la cuenta de/ }).click();
  await expect(aviso).toBeVisible({ timeout: 2_000 });
  await context.close();
});
