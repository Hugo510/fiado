import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  account,
  accountLink,
  armSimulator,
  device,
  payWithSimulator,
  seedCustomer,
  type Seeded,
} from "./tienda";

/**
 * Recorrido C (el cliente paga desde su celular), con dos navegadores: el del
 * cliente, sin sesión y solo con su enlace, y el del mostrador, con sesión.
 */

async function phoneOf(browser: Browser, customer: Seeded): Promise<Page> {
  const celular = await browser.newContext();
  const cliente = await celular.newPage();
  await cliente.goto(await accountLink(customer.id));
  await expect(cliente.getByRole("heading", { name: `Hola, ${customer.firstName}` })).toBeVisible();
  return cliente;
}

async function ownChargeId(customer: Seeded): Promise<string> {
  const { pendingCharges } = await account(customer.id);
  expect(pendingCharges).toHaveLength(1);
  return pendingCharges[0].id;
}

test("el cliente paga una parte desde su celular y el mostrador se entera", async ({ browser }) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos y pan", 9_000],
  ]);
  const mostrador = await device(browser, "empleado");
  const cliente = await phoneOf(browser, lupita);

  await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();
  await expect(cliente.getByRole("heading", { name: "Pagar" })).toBeVisible();
  // Por omisión, todo: el botón dice lo que hace, con el monto.
  await expect(cliente.getByRole("button", { name: "Pagar $240.00" })).toBeEnabled();

  // Con teclado: otra cantidad, y la solicitud a su celular.
  await cliente.getByRole("radio", { name: /Todo/ }).focus();
  await cliente.keyboard.press("ArrowDown");
  await expect(cliente.getByRole("radio", { name: /Otra cantidad/ })).toBeChecked();
  // El cliente usa el mismo teclado de montos que la tienda; con teclado físico se escribe igual.
  await expect(cliente.getByRole("group", { name: "Teclado de montos" })).toBeVisible();
  await cliente.keyboard.type("5");
  await expect(cliente.locator("main").getByRole("alert")).toContainText("El abono mínimo es de $10.00");
  await expect(cliente.getByRole("button", { name: "Pagar", exact: true })).toBeDisabled();
  await cliente.keyboard.type("00");
  await expect(cliente.locator("main").getByRole("alert")).toContainText("Es más de lo que puedes pagar ahora");
  await cliente.keyboard.press("Backspace");
  await expect(cliente.getByText("Te quedarían")).toContainText("$190.00");
  await cliente.keyboard.press("Backspace");
  await cliente.keyboard.press("Backspace");
  // Y con toques: 1, 0, 0.
  const teclado = cliente.getByRole("group", { name: "Teclado de montos" });
  await teclado.getByRole("button", { name: "1", exact: true }).click();
  await teclado.getByRole("button", { name: "0", exact: true }).click();
  await teclado.getByRole("button", { name: "0", exact: true }).click();
  await expect(cliente.getByText("Te quedarían")).toContainText("$140.00");
  await expect(cliente.getByRole("radio", { name: /solicitud a tu celular/ })).toBeChecked();
  await cliente.getByRole("radio", { name: /solicitud a tu celular/ }).focus();
  await cliente.keyboard.press("Enter");

  await expect(cliente.getByRole("status").filter({ hasText: "Esperando tu pago" })).toBeVisible();
  await expect(cliente.getByText("Acéptalo. Esta página cambia sola.")).toBeVisible();
  const before = await account(lupita.id);
  expect(before.customer.reservedCents).toBe(10_000);

  // pey avisa: la página del cliente cambia sola y el mostrador lo anuncia en menos de 5 s.
  const loads: string[] = [];
  cliente.on("framenavigated", (frame) => loads.push(frame.url()));
  payWithSimulator(await ownChargeId(lupita));
  const paidAt = Date.now();
  const aviso = mostrador.page.getByRole("status").filter({ hasText: "Desde su celular" });
  await expect(aviso).toContainText("pagó $100.00", { timeout: 5_000 });
  expect(Date.now() - paidAt).toBeLessThan(5_000);
  // El aviso sale abajo, sobre la barra: no tapa el encabezado ni el total por cobrar.
  const caja = await aviso.locator("> div").first().boundingBox();
  const total = await mostrador.page.getByRole("region", { name: /Por cobrar|Clientes que deben/ }).boundingBox();
  const barra = await mostrador.page.getByRole("navigation", { name: "Secciones" }).boundingBox();
  expect(caja!.y).toBeGreaterThan(total!.y + total!.height);
  expect(caja!.y + caja!.height).toBeLessThanOrEqual(barra!.y);
  await expect(cliente.getByRole("heading", { name: "Pagado" })).toBeVisible({ timeout: 5_000 });
  expect(loads).toEqual([]);
  await expect(cliente.getByText(/Confirmado por CoDi · Folio F-/)).toBeVisible();
  await expect(cliente.getByText("Te faltan $140.00")).toBeVisible();

  await cliente.getByRole("button", { name: "Ver comprobante" }).click();
  await expect(cliente.getByRole("heading", { name: "Comprobante" })).toBeVisible();
  await cliente.getByRole("button", { name: "Volver a mi cuenta" }).click();
  await expect(cliente.getByRole("region", { name: "Tu saldo" })).toContainText("$140.00");
  await expect(cliente.getByRole("region", { name: "Tus notas" })).toContainText("Faltan $50.00");

  const after = await account(lupita.id);
  expect(after.customer).toMatchObject({ balanceCents: 14_000, reservedCents: 0 });
  expect(after.pendingCharges).toEqual([]);
});

test("si la solicitud al celular falla, paga con código; puede cancelar y retomar", async ({
  browser,
}) => {
  const lupita = await seedCustomer([["Abarrotes", 8_000]]);
  const cliente = await phoneOf(browser, lupita);
  await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();

  armSimulator("push-rejected");
  await cliente.getByRole("button", { name: "Pagar $80.00" }).click();
  await expect(cliente.locator("main").getByRole("alert")).toContainText("No se te cobró nada");
  expect((await account(lupita.id)).customer.reservedCents).toBe(0);

  await cliente.getByRole("button", { name: "Pagar $80.00 con código QR" }).click();
  await expect(cliente.getByRole("img", { name: "Código QR para pagar con CoDi" })).toBeVisible();
  await expect(cliente.getByRole("timer")).toHaveText(/^\d:\d\d$/);

  // Sin pago todavía: «Ya pagué, revisar» lo dice y sigue esperando.
  await cliente.getByRole("button", { name: "Ya pagué, revisar" }).click();
  await expect(cliente.getByText("El banco todavía no reporta tu pago")).toBeVisible();
  // Si pey no deja consultar (403), lo dice en español y el cobro sigue esperando el aviso.
  armSimulator("query-forbidden");
  await cliente.getByRole("button", { name: "Ya pagué, revisar" }).click();
  await expect(cliente.locator("main").getByRole("alert")).toContainText(
    "No pudimos confirmar tu pago con pey. Si ya pagaste, espera: el aviso llega solo.",
  );

  // Cierra y vuelve a abrir su enlace: la cuenta le ofrece seguir con ese pago.
  await cliente.reload();
  await expect(cliente.getByRole("region", { name: "Cobros en curso" })).toContainText("$80.00");
  await cliente.getByRole("button", { name: "Seguir con tu pago de $80.00" }).click();
  await expect(cliente.getByRole("img", { name: "Código QR para pagar con CoDi" })).toBeVisible();

  await cliente.getByRole("button", { name: "Cancelar este cobro" }).click();
  await expect(cliente.getByRole("button", { name: "Pagar $80.00" })).toBeEnabled();
  expect((await account(lupita.id)).pendingCharges).toEqual([]);

  // Vuelve a intentarlo con la solicitud a su celular y ahora sí paga todo.
  await cliente.getByRole("button", { name: "Pagar $80.00" }).click();
  await expect(cliente.getByText("Acéptalo. Esta página cambia sola.")).toBeVisible();
  payWithSimulator(await ownChargeId(lupita));
  await expect(cliente.getByRole("heading", { name: "Pagado" })).toBeVisible({ timeout: 5_000 });
  await expect(cliente.getByText("Ya no debes nada")).toBeVisible();
});

test("un solo pago propio a la vez: otra pestaña lo ve y puede cambiarlo", async ({ browser }) => {
  const lupita = await seedCustomer([["Abarrotes", 20_000]]);
  const cliente = await phoneOf(browser, lupita);
  const otra = await cliente.context().newPage();
  await otra.goto(cliente.url());
  await otra.getByRole("button", { name: "Pagar desde mi celular" }).click();

  await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();
  await cliente.getByRole("button", { name: "Pagar $200.00" }).click();
  await expect(cliente.getByText("Acéptalo. Esta página cambia sola.")).toBeVisible();

  // La otra pestaña, que no sabía del cobro, pide algo distinto.
  await otra.getByRole("radio", { name: /Otra cantidad/ }).check();
  await otra.keyboard.type("50");
  await otra.getByRole("button", { name: "Pagar $50.00" }).click();
  await expect(otra.locator("main").getByRole("alert")).toContainText("Ya tienes un pago en curso por $200.00");
  expect((await account(lupita.id)).customer.reservedCents).toBe(20_000);

  await otra.getByRole("button", { name: "Cancelarlo y pagar $50.00" }).click();
  await expect(otra.getByText("Acéptalo. Esta página cambia sola.")).toBeVisible();
  const now = await account(lupita.id);
  expect(now.customer.reservedCents).toBe(5_000);
  expect(now.pendingCharges).toHaveLength(1);
  // La primera pestaña se entera sola de que su cobro se canceló.
  await expect(cliente.getByRole("heading", { name: "El cobro se canceló" })).toBeVisible({
    timeout: 5_000,
  });
});

for (const [nombre, viewport] of [
  ["vertical (375 × 812)", { width: 375, height: 812 }],
  ["apaisado (812 × 375)", { width: 812, height: 375 }],
] as const) {
  test(`con «Otra cantidad» y el teclado abierto, el botón de pagar se ve sin deslizar: ${nombre}`, async ({
    browser,
  }) => {
    const lupita = await seedCustomer([["Abarrotes", 20_000]]);
    const celular = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
    const cliente = await celular.newPage();
    await cliente.goto(await accountLink(lupita.id));
    await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();
    await expect(cliente.getByRole("heading", { name: "Pagar" })).toBeVisible();

    await cliente.getByRole("radio", { name: /Otra cantidad/ }).check();
    const teclado = cliente.getByRole("group", { name: "Teclado de montos" });
    await teclado.getByRole("button", { name: "1", exact: true }).click();
    await teclado.getByRole("button", { name: "0", exact: true }).click();
    await teclado.getByRole("button", { name: "Escribir centavos" }).click();
    await teclado.getByRole("button", { name: "5", exact: true }).click();
    await teclado.getByRole("button", { name: "0", exact: true }).click();

    // Vuelve arriba: el botón no depende de hasta dónde se deslizó para teclear.
    await cliente.evaluate(() => window.scrollTo(0, 0));
    const pagar = cliente.getByRole("button", { name: "Pagar $10.50" });
    await expect(pagar).toBeInViewport({ ratio: 1 });
    await expect(pagar).toBeEnabled();
    // Nada lo tapa: el punto del centro del botón es el botón.
    const box = await pagar.boundingBox();
    expect(box).not.toBeNull();
    const encima = await cliente.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "",
      [box!.x + box!.width / 2, box!.y + box!.height / 2],
    );
    expect(encima).toContain("Pagar $10.50");
    await celular.close();
  });
}
