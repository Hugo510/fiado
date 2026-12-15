import { execFileSync } from "node:child_process";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeCognito } from "./cognito";

/**
 * Alta de una tienda nueva con su propia CLABE. Quien se registra nace sin
 * negocio, da de alta su tienda y arranca con la libreta vacía: puede fiar
 * desde el primer momento y cobra cuando su cuenta queda activa. Lo que anota
 * no lo ve la tienda de la instalación, ni al revés.
 */

const ROOT = path.resolve(__dirname, "..", "..");
const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;

/** CLABE ficticia: 17 dígitos inventados más su dígito de control. */
function fakeClabe(): string {
  const first17 = `646180${String(Date.now()).slice(-11)}`;
  const weights = [3, 7, 1];
  let sum = 0;
  for (let index = 0; index < 17; index += 1) sum += (Number(first17[index]) * weights[index % 3]) % 10;
  return `${first17}${(10 - (sum % 10)) % 10}`;
}

/** Lo que harían Banxico y el proceso programado: las cuentas en trámite cambian de estado. */
function bank(action: "active" | "error"): void {
  execFileSync(process.execPath, ["scripts/py.mjs", "-m", "fiado_local.bank_accounts", action], {
    cwd: ROOT,
    stdio: "pipe",
  });
}

async function withFlags(page: Page, flags: Record<string, boolean>): Promise<void> {
  await page.route("**/config.json", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...flags } });
  });
}

async function axe(page: Page): Promise<string[]> {
  // Las entradas animadas pasan por transparencias: se revisa ya en reposo.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((each) => each.effect?.getComputedTiming().iterations !== Infinity)
        .map((each) => each.finished.catch(() => undefined)),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations.map((violation) => violation.id);
}

async function call<T>(token: string, method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** Recorre el registro hasta la libreta de la tienda nueva. Devuelve su token ficticio. */
async function registerStore(page: Page, storeName: string, clabe: string): Promise<string> {
  await page.goto("/registro/");
  await expect(page.getByRole("heading", { level: 1, name: "Registrar mi tienda" })).toBeVisible();
  await expect(page.getByText("Paso 1 de 2: tu cuenta")).toBeVisible();
  await page.getByRole("button", { name: "Crear una cuenta ficticia y seguir" }).click();
  await expect(page.getByText("Paso 2 de 2: tu tienda")).toBeVisible();
  await page.getByLabel("Nombre de tu tienda").fill(storeName);
  await page.getByLabel("Titular de la cuenta").fill("Rosa Ficticia Mendoza");
  await page.getByLabel("CLABE donde recibirás los pagos").fill(clabe);
  await page.getByRole("button", { name: "Registrar mi tienda" }).click();
  await expect(page.getByRole("heading", { name: "Primeros pasos" })).toBeVisible();
  const token = await page.evaluate(() => window.localStorage.getItem("fiado.dev-token"));
  expect(token).toMatch(/^dev-nueva-/);
  return token as string;
}

test("se ofrece el registro en el inicio y en Entrar; apagado, no existe", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Registrar mi tienda" }).first().click();
  await expect(page).toHaveURL(/\/registro\/$/);
  await expect(page.getByText("Paso 1 de 2: tu cuenta")).toBeVisible();
  expect(await axe(page)).toEqual([]);

  await page.goto("/entrar/");
  await expect(page.getByRole("link", { name: "¿Tienda nueva? Registra tu tienda" })).toBeVisible();

  // Con el interruptor apagado, como nace en AWS.
  await withFlags(page, { selfServiceStores: false });
  await page.goto("/entrar/");
  await expect(page.getByRole("button", { name: "Entrar como dueña" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Registra tu tienda/ })).toHaveCount(0);
  await page.goto("/registro/");
  await expect(page.getByText("El registro de tiendas nuevas no está disponible por ahora")).toBeVisible();
  await expect(page.getByRole("button", { name: /Crear una cuenta/ })).toHaveCount(0);
});

test("la CLABE se revisa antes de enviar: 18 dígitos y dígito de control", async ({ page }) => {
  const clabe = fakeClabe();
  await page.goto("/registro/");
  await page.getByRole("button", { name: "Crear una cuenta ficticia y seguir" }).click();
  await page.getByLabel("Nombre de tu tienda").fill("Abarrotes La Prueba");
  await page.getByLabel("Titular de la cuenta").fill("Rosa Ficticia Mendoza");
  const field = page.getByLabel("CLABE donde recibirás los pagos");
  const submit = page.getByRole("button", { name: "Registrar mi tienda" });

  await field.fill(clabe.slice(0, 12));
  await submit.click();
  await expect(page.getByText("La CLABE son 18 dígitos y llevas 12")).toBeVisible();

  const wrong = `${clabe.slice(0, 17)}${(Number(clabe[17]) + 1) % 10}`;
  await field.fill(wrong);
  await submit.click();
  await expect(page.getByText("Esa CLABE no es válida")).toBeVisible();
  await expect(field).toBeFocused();
  expect(await axe(page)).toEqual([]);

  // Sin tienda no hay libreta: cualquier otra pantalla regresa al registro.
  await page.goto("/");
  await expect(page).toHaveURL(/\/registro\/$/);
  await expect(page.getByText("Paso 2 de 2: tu tienda")).toBeVisible();
});

test("la tienda nueva arranca vacía, fía desde el primer día y cobra cuando su cuenta se activa", async ({
  page,
}) => {
  const storeName = `Abarrotes Nuevos ${Date.now().toString(36).toUpperCase()}`;
  const clabe = fakeClabe();
  const token = await registerStore(page, storeName, clabe);

  // Libreta vacía, con su nombre, el aviso de la cuenta y los primeros pasos.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(storeName).first()).toBeVisible();
  const aviso = page.getByRole("status", { name: "Estado de tu cuenta para cobrar" });
  await expect(aviso).toContainText(`terminación ${clabe.slice(-4)} aún no está activa`);
  await expect(aviso).toContainText("Banxico la activa en hasta 5 días hábiles");
  await expect(page.getByText("0 de 3 pasos")).toBeVisible();
  await expect(page.getByText("0 de 0 clientes deben")).toBeVisible();
  // La CLABE completa no vuelve del servidor ni queda en la pantalla.
  expect(await page.content()).not.toContain(clabe);
  expect(await axe(page)).toEqual([]);

  // Fía desde el primer momento.
  const { customer } = await call<{ customer: { id: string } }>(token, "POST", "/api/customers", {
    name: "Chela Nueva Robles",
    phone: `55${String(Date.now()).slice(-8)}`,
    consent: true,
  });
  await call(token, "POST", "/api/debts", { customerId: customer.id, concept: "Pan", amountCents: 4500 });
  await page.reload();
  await expect(page.getByText("2 de 3 pasos")).toBeVisible();

  // Cobrar todavía no: lo dice con claridad y no crea nada.
  await page.goto(`/cliente/?id=${encodeURIComponent(customer.id)}`);
  await page.getByRole("button", { name: "Cobrar todo: $45.00" }).click();
  await page.getByRole("button", { name: "Cobrar $45.00 con código" }).click();
  await expect(page.getByText("Tu cuenta para cobrar todavía no está activa")).toBeVisible();
  await expect(page.getByRole("button", { name: /link de pago/ })).toHaveCount(0);

  // La tienda de la instalación no ve a esa clienta, y la nueva no ve a los de ella.
  const main = await call<{ customers: { id: string }[] }>("dev-owner", "GET", "/api/customers");
  expect(main.customers.map((each) => each.id)).not.toContain(customer.id);
  const own = await call<{ customers: { id: string }[] }>(token, "GET", "/api/customers");
  expect(own.customers.map((each) => each.id)).toEqual([customer.id]);
  const foreign = await fetch(`${API}/api/customers/${customer.id}/debts`, {
    headers: { authorization: "Bearer dev-owner" },
  });
  expect(foreign.status).toBe(404);

  // Banxico activa la cuenta y el proceso programado lo anota: el aviso se quita solo.
  bank("active");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Primeros pasos" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Estado de tu cuenta para cobrar" })).toHaveCount(0);
  await expect(page.getByText("Todo listo")).toBeVisible();

  await page.goto(`/cliente/?id=${encodeURIComponent(customer.id)}`);
  await page.getByRole("button", { name: "Cobrar todo: $45.00" }).click();
  await page.getByRole("button", { name: "Cobrar $45.00 con código" }).click();
  await expect(page.getByRole("img", { name: /Código QR/ })).toBeVisible();
});

test("si la cuenta no se pudo activar, la tienda lo sabe y sigue fiando", async ({ page }) => {
  const clabe = fakeClabe();
  await registerStore(page, "Abarrotes Con Tropiezo", clabe);
  bank("error");
  await page.reload();
  const aviso = page.getByRole("status", { name: "Estado de tu cuenta para cobrar" });
  await expect(aviso).toContainText(`terminación ${clabe.slice(-4)} no se pudo activar`);
  await expect(aviso).toContainText("Puedes seguir anotando fiado");
  expect(await axe(page)).toEqual([]);
});

// --- La pantalla del despliegue en AWS: correo, contraseña y código, con Cognito simulado ---

const EMAIL = "nueva@tienda.example";
/** Contraseña ficticia armada al vuelo: en el repositorio no se escribe ninguna. */
const PASSWORD = ["clave", "ficticia", Date.now().toString(36)].join("-");

test("con Cognito: crea la cuenta, confirma el correo con el código y sigue", async ({ page }) => {
  const cognito = await fakeCognito(page, { selfServiceStores: true });
  await page.goto("/registro/");
  const form = page.locator("form");
  await expect(form).toHaveAttribute("method", "post");
  await expect(page.getByLabel("Correo")).toHaveAttribute("autocomplete", "username");
  const password = page.getByLabel("Contraseña", { exact: true });
  await expect(password).toHaveAttribute("autocomplete", "new-password");
  expect(await axe(page)).toEqual([]);

  // Lo que falta se dice en su campo, sin llamar a Cognito.
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await expect(page.getByText("Escribe tu correo completo.")).toBeVisible();
  await page.getByLabel("Correo").fill(EMAIL);
  await password.fill("corta");
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await expect(form.getByRole("alert")).toContainText("Al menos 10 caracteres");
  expect(cognito.calls).toEqual([]);

  // Un correo que ya tiene cuenta.
  await password.fill(PASSWORD);
  cognito.failNext("SignUp", "UsernameExistsException", "An account with the given email already exists.");
  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await expect(page.getByText("Ese correo ya tiene cuenta.")).toBeVisible();

  await page.getByRole("button", { name: "Crear mi cuenta" }).click();
  await expect(page.getByText(`Mandamos un código de 6 dígitos a ${EMAIL}`)).toBeVisible();
  const code = page.getByLabel("Código del correo");
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  expect(await axe(page)).toEqual([]);

  await page.getByRole("button", { name: "Enviar otro código" }).click();
  await expect(page.getByText("Te mandamos otro código")).toBeVisible();

  cognito.failNext("ConfirmSignUp", "CodeMismatchException", "Invalid verification code provided.");
  await code.fill("000000");
  await page.getByRole("button", { name: "Confirmar mi correo" }).click();
  await expect(page.getByText("El código no coincide.")).toBeVisible();

  await code.fill("123456");
  await page.getByRole("button", { name: "Confirmar mi correo" }).click();
  // El Cognito simulado no deja entrar: con la cuenta ya confirmada, se entra en Entrar.
  await expect(page).toHaveURL(/\/entrar\/$/);
  expect(cognito.calls.filter((call) => call !== "InitiateAuth" && call !== "RespondToAuthChallenge")).toEqual([
    "SignUp",
    "SignUp",
    "ResendConfirmationCode",
    "ConfirmSignUp",
    "ConfirmSignUp",
  ]);
  await expect(page.getByRole("link", { name: "¿Tienda nueva? Registra tu tienda" })).toBeVisible();
});

test("con Cognito: quien entra sin confirmar su correo sabe qué hacer", async ({ page }) => {
  const cognito = await fakeCognito(page, { selfServiceStores: true });
  await page.goto("/entrar/");
  await page.getByLabel("Correo").fill(EMAIL);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  cognito.failNext("InitiateAuth", "UserNotConfirmedException", "User is not confirmed.");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByText("Te falta confirmar tu correo.")).toBeVisible();

  // «Ya tengo mi código» lleva al paso del código sin crear la cuenta otra vez.
  await page.getByRole("link", { name: "¿Tienda nueva? Registra tu tienda" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Registrar mi tienda" })).toBeVisible();
  await page.getByLabel("Correo").fill(EMAIL);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Ya tengo mi código" }).click();
  await expect(page.getByLabel("Código del correo")).toBeVisible();
  expect(cognito.calls).not.toContain("SignUp");
});
