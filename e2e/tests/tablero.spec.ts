import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  chargeIdOf,
  device,
  openCustomer,
  payWithSimulator,
  receiptsOf,
  resetTable,
  seedCustomer,
} from "./tienda";

/**
 * «Fiado en la calle»: el tablero de la dueña. Se arma con lo que ya está
 * sumado en cada cliente y con lecturas por rango de fechas; aquí se comprueba
 * lo que ve la dueña después de un día de tienda y que el empleado no entra.
 */

// Las cifras del tablero son del negocio entero: la tabla empieza vacía.
test.beforeEach(() => resetTable());

test("la dueña ve cuánto le deben, quién, cómo cobró y qué se cerró por fuera", async ({ browser }) => {
  const lupita = await seedCustomer([
    ["Abarrotes", 15_000],
    ["Refrescos", 5_000],
  ]);
  const chuy = await seedCustomer([["Garrafón", 4_400]]);
  const tienda = await device(browser, "dueña");

  // Lupita paga todo en el mostrador con CoDi; a Chuy se le cierra la nota por fuera.
  await openCustomer(tienda.page, lupita);
  await tienda.page.getByRole("button", { name: "Cobrar todo: $200.00" }).click();
  await tienda.page.getByRole("button", { name: "Cobrar $200.00 con código" }).click();
  await expect(tienda.page).toHaveURL(/\/cobro\/\?id=/);
  payWithSimulator(chargeIdOf(tienda.page));
  await expect.poll(async () => (await receiptsOf(lupita.id)).receipts.length).toBe(1);

  await openCustomer(tienda.page, chuy);
  await tienda.page.getByRole("button", { name: "Se pagó por fuera la nota Garrafón" }).click();
  await tienda.page
    .getByRole("dialog", { name: "¿Se pagó por fuera?" })
    .getByRole("button", { name: "Cerrar la nota: $44.00 por fuera" })
    .click();
  await expect(tienda.page.getByText("Al corriente")).toBeVisible();

  // Queda uno que sí debe.
  const rosa = await seedCustomer([["Pan dulce", 9_000]]);

  // La pantalla del cliente no tiene barra de secciones: se entra desde la libreta.
  await tienda.page.goto("/");
  await tienda.page
    .getByRole("navigation", { name: "Secciones" })
    .getByRole("link", { name: "En la calle" })
    .click();
  await expect(tienda.page.getByRole("heading", { name: "Fiado en la calle" })).toBeVisible();

  const main = tienda.page.getByRole("main");
  await expect(main.getByText("Te deben", { exact: true })).toBeVisible();
  await expect(main.getByText("1 cliente", { exact: true }).first()).toBeVisible();

  const antiguedad = main.getByRole("region", { name: "Qué tan viejo es lo que te deben" });
  await expect(antiguedad.getByRole("listitem").filter({ hasText: "Hasta 7 días" })).toContainText("$90.00");

  const deudores = main.getByRole("region", { name: "Quién debe más, y desde hace cuánto" });
  await expect(deudores.getByRole("listitem")).toHaveCount(1);
  await expect(deudores.getByRole("link", { name: new RegExp(rosa.name) })).toContainText("$90.00");

  const semana = main.getByRole("region", { name: /semana/i }).first();
  await expect(semana.getByRole("row", { name: /hoy/ })).toContainText("$334.00");
  await expect(semana.getByRole("row", { name: /hoy/ })).toContainText("$200.00");

  const origen = main.getByRole("region", { name: "Cómo cobraste esta semana" });
  await expect(origen.getByRole("listitem").filter({ hasText: "En el mostrador" })).toContainText("$200.00");
  await expect(origen.getByRole("listitem").filter({ hasText: "Desde su celular" })).toContainText("$0.00");

  // $200 con CoDi y $44 por fuera: 82 % y 18 %.
  const cierres = main.getByRole("region", { name: "De lo que se cerró: con CoDi y por fuera" });
  const siete = cierres.getByRole("listitem").filter({ hasText: "Últimos 7 días" });
  await expect(siete).toContainText("Con CoDi · 82%");
  await expect(siete).toContainText("$200.00");
  await expect(siete).toContainText("Por fuera · 18%");
  await expect(siete).toContainText("(1 nota)");
  await expect(siete).toContainText("$44.00");

  // Quién anotó y quién cobró: etiquetas, nunca correos.
  const personas = main.getByRole("region", { name: "Quién anotó y quién cobró esta semana" });
  await expect(personas.getByRole("listitem").filter({ hasText: "4 notas anotadas" })).toContainText("$334.00");
  await expect(personas.getByRole("listitem").filter({ hasText: "1 cobro pagado" })).toContainText("$200.00");
  await expect(personas).not.toContainText("@");

  const { violations } = await new AxeBuilder({ page: tienda.page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);

  // Cada fila abre al cliente.
  await deudores.getByRole("link", { name: new RegExp(rosa.name) }).click();
  await expect(tienda.page.getByRole("heading", { name: rosa.name })).toBeVisible();
});

test("el empleado no ve el tablero ni puede abrirlo", async ({ browser }) => {
  await seedCustomer([["Pan dulce", 9_000]]);
  const mostrador = await device(browser, "empleado");

  await expect(
    mostrador.page.getByRole("navigation", { name: "Secciones" }).getByRole("link", { name: "En la calle" }),
  ).toHaveCount(0);

  // Por la dirección tampoco: la API le niega las cifras y la pantalla lo regresa a la libreta.
  const denied = mostrador.page.waitForResponse((response) => response.url().includes("/api/dashboard"), {
    timeout: 3_000,
  });
  await mostrador.page.goto("/tablero/");
  await expect(mostrador.page).toHaveURL(/localhost:\d+\/$/);
  await expect(mostrador.page.getByRole("heading", { name: "Fiado en la calle" })).toHaveCount(0);
  await denied.then(
    (response) => expect(response.status()).toBe(403),
    () => undefined, // La pantalla ni siquiera llegó a pedirlas.
  );

  const response = await fetch(`http://localhost:${process.env.LOCAL_API_PORT ?? 8787}/api/dashboard`, {
    headers: { authorization: "Bearer dev-employee" },
  });
  expect(response.status).toBe(403);
});
