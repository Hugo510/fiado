import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

/**
 * La página de lo que no existe: en español, con la marca, sin pedir sesión y
 * con el camino de vuelta a la libreta. En AWS, CloudFront sirve esta misma
 * página (404.html) para cualquier dirección sin archivo.
 */
test("una dirección que no existe muestra la página 404 de Fiado", async ({ page }) => {
  const response = await page.goto("/esta-pagina-no-existe/");
  expect(response?.status()).toBe(404);

  await expect(page.getByRole("heading", { name: "No encontramos esa página" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Fiado" })).toBeVisible();
  await expect(page.getByText("This page could not be found")).toHaveCount(0);
  await expect(page).toHaveTitle("No encontramos esa página · Fiado");

  // La entrada suave cambia la opacidad: el contraste se mide al terminar.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((violation) => violation.id)).toEqual([]);

  // Sin sesión, el botón lleva al inicio de la aplicación: la página pública (o Entrar si está apagada).
  await page.getByRole("link", { name: "Volver a la libreta" }).click();
  await expect(page).toHaveURL(/\/(entrar\/)?$/);
});
