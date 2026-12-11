import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeCognito } from "./cognito";

/**
 * Inicio de sesión con correo y contraseña (la pantalla del despliegue en AWS),
 * con Cognito simulado en el navegador. Correos y contraseñas son ficticios.
 */
const EMAIL = "duena@tienda.example";
/** Contraseñas ficticias armadas al vuelo: en el repositorio no se escribe ninguna. */
const fake = (...parts: string[]) => [...parts, Date.now().toString(36)].join("-");
const PASSWORD = fake("clave", "ficticia");

async function open(page: Page) {
  await page.goto("/entrar/");
  await expect(page.getByLabel("Correo")).toBeVisible();
}

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect.soft(violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.html}`)).toEqual([]);
}

test("el formulario es uno de verdad y los gestores de contraseñas lo reconocen", async ({ page }) => {
  await fakeCognito(page);
  await open(page);

  const form = page.locator("form");
  await expect(form).toHaveAttribute("method", "post");
  const email = page.getByLabel("Correo");
  await expect(email).toHaveAttribute("type", "email");
  await expect(email).toHaveAttribute("name", "email");
  await expect(email).toHaveAttribute("autocomplete", "username");
  await expect(email).toHaveAttribute("autocapitalize", "none");
  await expect(email).toHaveAttribute("enterkeyhint", "next");
  const password = page.getByLabel("Contraseña", { exact: true });
  await expect(password).toHaveAttribute("type", "password");
  await expect(password).toHaveAttribute("name", "password");
  await expect(password).toHaveAttribute("autocomplete", "current-password");
  await expect(form.locator('button[type="submit"]')).toHaveText("Entrar");

  // Mostrar y ocultar la contraseña, sin perder lo escrito.
  await password.fill(PASSWORD);
  const toggle = page.getByRole("button", { name: "Mostrar contraseña" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue(PASSWORD);
  await toggle.click();
  await expect(password).toHaveAttribute("type", "password");
  await expectAccessible(page);
});

test("Enter envía, el botón muestra la carga y un doble envío no sale dos veces", async ({ page }) => {
  const cognito = await fakeCognito(page);
  cognito.delayMs = 600;
  await open(page);

  // Enter en el correo pasa a la contraseña en vez de enviar a medias.
  await page.getByLabel("Correo").fill(EMAIL);
  await page.getByLabel("Correo").press("Enter");
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeFocused();
  expect(cognito.calls).toEqual([]);

  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Contraseña", { exact: true }).press("Enter");
  await page.getByLabel("Contraseña", { exact: true }).press("Enter");
  const submit = page.locator('form button[type="submit"]');
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAttribute("aria-busy", "true");
  await expect(submit).toHaveText("Entrando");

  // Contraseña incorrecta o usuario inexistente: el mismo mensaje, en español.
  await expect(page.locator("form").getByRole("alert")).toHaveText("El correo o la contraseña no coinciden.");
  expect(cognito.calls.filter((call) => call === "InitiateAuth")).toHaveLength(1);
  await expect(submit).toBeEnabled();
});

test("los errores se explican en español: campos vacíos, demasiados intentos y sin conexión", async ({
  page,
  context,
}) => {
  const cognito = await fakeCognito(page);
  await open(page);
  const submit = page.locator('form button[type="submit"]');

  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("Escribe tu correo completo.");
  await page.getByLabel("Correo").fill(EMAIL);
  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("Escribe tu contraseña.");
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeFocused();
  expect(cognito.calls).toEqual([]);

  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  cognito.failNext("InitiateAuth", "UserNotFoundException", "User does not exist.");
  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("El correo o la contraseña no coinciden.");

  cognito.failNext("InitiateAuth", "NotAuthorizedException", "Password attempts exceeded");
  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "Demasiados intentos. Espera unos minutos y vuelve a probar.",
  );

  await context.setOffline(true);
  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "Sin conexión. Revisa tu internet y vuelve a intentarlo.",
  );
  await context.setOffline(false);
});

test("la primera entrada pide contraseña nueva, con botón para verla", async ({ page }) => {
  await fakeCognito(page, { firstSignIn: true });
  await open(page);
  await page.getByLabel("Correo").fill(EMAIL);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();

  await expect(page.getByText("Es tu primera vez.")).toBeVisible();
  const fresh = page.getByLabel("Nueva contraseña", { exact: true });
  await expect(fresh).toBeFocused();
  await expect(fresh).toHaveAttribute("type", "password");
  await expect(fresh).toHaveAttribute("name", "new-password");
  await expect(fresh).toHaveAttribute("autocomplete", "new-password");
  // El correo sigue en el formulario para que el gestor guarde la contraseña con su usuario.
  await expect(page.locator('form input[name="email"]')).toHaveValue(EMAIL);

  const toggle = page.getByRole("button", { name: "Mostrar contraseña" });
  await fresh.fill(fake("c").slice(0, 6));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(fresh).toHaveAttribute("type", "text");
  await page.locator('form button[type="submit"]').click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Al menos 10 caracteres");
  await expectAccessible(page);
});

test("«¿Olvidaste tu contraseña?» manda el código al correo y guarda la nueva", async ({ page }) => {
  const cognito = await fakeCognito(page);
  await open(page);
  await page.getByLabel("Correo").fill(EMAIL);
  await page.getByRole("button", { name: "¿Olvidaste tu contraseña?" }).click();

  // El correo ya escrito se conserva.
  await expect(page.getByLabel("Correo")).toHaveValue(EMAIL);
  await page.getByRole("button", { name: "Enviar código" }).click();
  await expect(page.getByText(`Si ${EMAIL} tiene cuenta, ya le llegó un código`)).toBeVisible();
  expect(cognito.calls).toEqual(["ForgotPassword"]);
  const code = page.getByLabel("Código del correo");
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expectAccessible(page);

  await code.fill("123456");
  await page.getByLabel("Nueva contraseña", { exact: true }).fill(fake("libreta", "nueva"));
  cognito.failNext("ConfirmForgotPassword", "CodeMismatchException", "Invalid verification code");
  await page.getByRole("button", { name: "Guardar contraseña y entrar" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "El código no coincide. Revisa el correo y escríbelo de nuevo.",
  );

  await page.getByRole("button", { name: "Enviar otro código" }).click();
  await expect(page.locator("form").getByRole("status")).toHaveText("Te mandamos otro código. El anterior ya no sirve.");

  // Con el código bueno la contraseña queda guardada. El Cognito simulado no
  // abre sesión, así que la pantalla regresa a entrar y lo dice.
  await code.fill("654321");
  await page.getByRole("button", { name: "Guardar contraseña y entrar" }).click();
  await expect(page.locator("form").getByRole("status")).toHaveText("Contraseña guardada. Entra con ella.");
  expect(cognito.calls.filter((call) => call === "ConfirmForgotPassword")).toHaveLength(2);
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");
});

test("pedir el código no revela si el correo tiene cuenta", async ({ page }) => {
  const cognito = await fakeCognito(page);
  await open(page);
  await page.getByRole("button", { name: "¿Olvidaste tu contraseña?" }).click();
  await page.getByLabel("Correo").fill("nadie@tienda.example");
  cognito.failNext("ForgotPassword", "UserNotFoundException", "Username/client id combination not found.");
  await page.getByRole("button", { name: "Enviar código" }).click();
  await expect(page.getByLabel("Código del correo")).toBeVisible();
  await expect(page.locator("form").getByRole("alert")).toHaveCount(0);

  await page.getByRole("button", { name: "Volver a entrar" }).click();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeVisible();
});
