import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  account,
  accountLink,
  device,
  fridaysWithAutoPush,
  pastThursdayAndFriday,
  payWithSimulator,
  resetClock,
  resetTable,
  runPayday,
  seedCustomer,
  setClock,
  type Seeded,
} from "./tienda";

/**
 * Recorrido D (día de pago), con dos navegadores: el del cliente, con su
 * enlace, y el del mostrador. El proceso se corre como en local, con
 * `npm run payday -- --at …` sobre el reloj simulado.
 */

const { thursday, friday } = pastThursdayAndFriday();

test.beforeEach(() => {
  resetTable();
  setClock(`${thursday} 12:00`);
});
test.afterEach(() => resetClock());

async function phoneOf(browser: Browser, customer: Seeded): Promise<Page> {
  const celular = await browser.newContext();
  const cliente = await celular.newPage();
  await cliente.goto(await accountLink(customer.id));
  await expect(cliente.getByRole("heading", { name: `Hola, ${customer.firstName}` })).toBeVisible();
  return cliente;
}

function todayRow(page: Page, customer: Seeded) {
  return page
    .getByRole("region", { name: "Hoy cobran" })
    .getByRole("button", { name: new RegExp(`^${customer.name}`) });
}

test("el cliente elige su día de pago, le llega el cobro y lo paga", async ({ browser }) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos y pan", 9_000],
  ]);
  const mostrador = await device(browser, "empleado");
  const cliente = await phoneOf(browser, lupita);

  // El cliente fija su día con teclado y autoriza el cobro a su celular.
  await cliente.getByRole("button", { name: "Elegir mi día de pago" }).click();
  const hoja = cliente.getByRole("dialog", { name: "Tu día de pago" });
  await expect(hoja.getByRole("button", { name: "Elige el día" })).toBeDisabled();
  await hoja.getByRole("button", { name: "viernes" }).focus();
  await cliente.keyboard.press("Enter");
  await hoja.getByRole("switch", { name: /Recibir el cobro en mi celular ese día/ }).focus();
  await cliente.keyboard.press("Space");
  await hoja.getByRole("button", { name: "Guardar: cada viernes" }).click();
  await expect(cliente.getByText("Tu día de pago: cada viernes")).toBeVisible();
  await expect(cliente.getByText("Ese día te llega el cobro a tu celular")).toBeVisible();
  await expect(cliente.getByRole("status").filter({ hasText: "quedó guardado" })).toBeVisible();

  // Es jueves: la tienda lo ve en su cuenta, pero todavía no en «Hoy cobran».
  await mostrador.page.goto(`/cliente/?id=${encodeURIComponent(lupita.id)}`);
  await expect(mostrador.page.getByText("Cada viernes", { exact: true })).toBeVisible();
  await expect(mostrador.page.getByText("Ese día se le manda el cobro")).toBeVisible();

  // Viernes antes de la hora: programado, sin enviar nada.
  runPayday(`${friday} 09:50`);
  expect((await account(lupita.id)).pendingCharges).toHaveLength(0);
  await mostrador.page.goto("/");
  await expect(todayRow(mostrador.page, lupita)).toContainText("Programado para las 10:00");

  // A las 10 sale la solicitud por todo lo que debe.
  runPayday(`${friday} 10:05`);
  runPayday(`${friday} 10:06`);
  await mostrador.page.reload();
  await expect(todayRow(mostrador.page, lupita)).toContainText("Cobro enviado · 10:05");
  await cliente.reload();
  await expect(cliente.getByText("Cobro de tu día de pago")).toBeVisible();
  await expect(cliente.getByText(/el cobro ya llegó a tu celular/)).toBeVisible();

  const { pendingCharges } = await account(lupita.id);
  expect(pendingCharges).toHaveLength(1);
  payWithSimulator(pendingCharges[0].id);

  // El mostrador se entera y «Hoy cobran» dice que pagó.
  await expect(
    mostrador.page.getByRole("status").filter({ hasText: "En su día de pago" }),
  ).toContainText("$240.00");
  await expect(todayRow(mostrador.page, lupita)).toContainText(/Pagó a las 10:\d\d/);
  await cliente.reload();
  await expect(cliente.getByText("No debes nada")).toBeVisible();
  await expect(cliente.getByRole("region", { name: "Tus pagos" }).getByRole("button")).toHaveCount(1);

  // Ese día ya no sale ninguna otra.
  runPayday(`${friday} 18:05`);
  expect((await account(lupita.id)).pendingCharges).toHaveLength(0);
});

test("la tienda fija el día, confirma la autorización y manda el cobro a mano", async ({
  browser,
}) => {
  const chuy = await seedCustomer([["Abarrotes", 8_000]]);
  const { page } = await device(browser, "dueña");

  await page.goto(`/cliente/?id=${encodeURIComponent(chuy.id)}`);
  await page.getByRole("button", { name: "Fijar su día de pago" }).click();
  const hoja = page.getByRole("dialog", { name: `Día de pago de ${chuy.firstName}` });
  await hoja.getByRole("button", { name: "viernes" }).click();

  // Encender el cobro automático exige confirmar que el cliente lo autorizó.
  await hoja.getByRole("switch", { name: /Mandarle el cobro ese día/ }).check();
  await expect(hoja.getByRole("button", { name: "Confirma que lo autorizó" })).toBeDisabled();
  await hoja.getByRole("switch", { name: /Mandarle el cobro ese día/ }).uncheck();
  await hoja.getByRole("button", { name: "Guardar: cada viernes" }).click();
  await expect(page.getByText("Sin cobro automático")).toBeVisible();

  // Sin autorización el proceso no manda nada: queda en la lista para cobrarle a mano.
  runPayday(`${friday} 10:05`);
  expect((await account(chuy.id)).pendingCharges).toHaveLength(0);
  await page.goto("/");
  await expect(todayRow(page, chuy)).toContainText("Sin cobro automático");
  await todayRow(page, chuy).click();
  const acciones = page.getByRole("dialog", { name: `Hoy cobra ${chuy.firstName}` });
  await expect(acciones.getByRole("button", { name: "Cobrar aquí con código" })).toBeVisible();
  await expect(acciones.getByRole("button", { name: "Compartir recordatorio" })).toBeVisible();
  await expect(acciones.getByRole("button", { name: "Mandar el cobro de $80.00 ahora" })).toBeVisible();
  await acciones.getByRole("button", { name: "Cerrar" }).click();

  // Desde la fila, de un toque y sin entrar a su cuenta.
  const hoy = page.getByRole("region", { name: "Hoy cobran" });
  await hoy.getByRole("button", { name: `Mandar el cobro de $80.00 ahora a ${chuy.name}` }).click();
  // El toque abre la confirmación del número; el cobro sale hasta el «sí».
  const confirmar = page.getByRole("dialog", { name: `Cobrar a ${chuy.firstName}` });
  await expect(confirmar.getByText(`¿Es el celular de ${chuy.firstName}?`)).toBeVisible();
  expect((await account(chuy.id)).pendingCharges).toHaveLength(0);
  await confirmar.getByRole("button", { name: "Sí, mandar el cobro" }).click();
  await expect(todayRow(page, chuy)).toContainText(/Cobro enviado · 10:\d\d/);
  await expect(hoy.getByRole("button", { name: /Mandar el cobro/ })).toHaveCount(0);

  const { pendingCharges } = await account(chuy.id);
  expect(pendingCharges).toHaveLength(1);
  payWithSimulator(pendingCharges[0].id);
  await expect(todayRow(page, chuy)).toContainText("Pagó");
});

test("si no paga a las 10, sale un segundo intento a las 18 y ninguno más ese día", async ({
  browser,
}) => {
  const lupita = await seedCustomer([["Abarrotes", 12_000]]);
  await fridaysWithAutoPush(lupita.id);
  const { page } = await device(browser, "empleado");

  // Primer intento a las 10: nadie lo paga y vence solo a los 10 minutos.
  runPayday(`${friday} 10:05`);
  const [primero] = (await account(lupita.id)).pendingCharges;
  expect(primero).toBeDefined();
  runPayday(`${friday} 12:00`);
  expect((await account(lupita.id)).pendingCharges).toHaveLength(0);
  await page.goto("/");
  await expect(todayRow(page, lupita)).toContainText("Programado para las 18:00");

  // Segundo intento a las 18, con un cobro nuevo.
  runPayday(`${friday} 18:05`);
  const [segundo] = (await account(lupita.id)).pendingCharges;
  expect(segundo.id).not.toBe(primero.id);
  await page.reload();
  await expect(todayRow(page, lupita)).toContainText("Segundo cobro enviado · 18:05");

  // Tampoco lo paga: ya no sale ninguno más y el mostrador lo dice.
  runPayday(`${friday} 19:00`);
  runPayday(`${friday} 21:30`);
  expect((await account(lupita.id)).pendingCharges).toHaveLength(0);
  await page.reload();
  await expect(todayRow(page, lupita)).toContainText("No pagó");
  expect((await account(lupita.id)).customer.balanceCents).toBe(12_000);
});
