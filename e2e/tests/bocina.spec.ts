import { execFileSync } from "node:child_process";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  account,
  pastThursdayAndFriday,
  payWithSimulator,
  resetClock,
  resetTable,
  seedCustomer,
  setClock,
  type Seeded,
} from "./tienda";

/**
 * La bocina de cobros y el modo mostrador. El navegador de la prueba no tiene
 * voz: se le pone una de mentira, en español de México, que solo apunta lo que
 * le piden decir. Así se comprueba qué se dice, en qué orden y cuántas veces.
 */

const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;
const { thursday } = pastThursdayAndFriday();

async function withFakeVoice(context: BrowserContext, voices: { lang: string }[]): Promise<void> {
  await context.addInitScript((available) => {
    const said: string[] = [];
    (window as unknown as { __dicho: string[] }).__dicho = said;
    const fake = {
      getVoices: () => available.map((voice) => ({ ...voice, name: voice.lang, localService: true })),
      speak: (utterance: { text: string }) => {
        if (utterance.text) said.push(utterance.text);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    // La frase de verdad no acepta una voz de mentira: también se sustituye.
    class FakeUtterance {
      voice: unknown = null;
      lang = "";
      volume = 1;
      constructor(readonly text: string) {}
      addEventListener(): void {}
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: FakeUtterance, configurable: true });
    Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
  }, voices);
}

const said = (page: Page) => page.evaluate(() => (window as unknown as { __dicho: string[] }).__dicho);

async function signIn(page: Page, who: "dueña" | "empleado"): Promise<void> {
  await page.goto("/entrar/");
  await page.getByRole("button", { name: new RegExp(`Entrar como ${who}`, "i") }).click();
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeAttached();
}

async function charge(customer: Seeded, amountCents?: number): Promise<string> {
  const response = await fetch(`${API}/api/charges`, {
    method: "POST",
    headers: { authorization: "Bearer dev-employee", "content-type": "application/json" },
    body: JSON.stringify(
      amountCents
        ? { customerId: customer.id, channel: "QR", amountCents }
        : { debtIds: customer.debtIds, channel: "QR" },
    ),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { charge: { id: string } }).charge.id;
}

function emit(kind: string, chargeId: string): void {
  execFileSync(process.execPath, ["scripts/py.mjs", "-m", "fiado_local.emit", kind, "--charge", chargeId], {
    cwd: path.resolve(__dirname, "..", ".."),
    stdio: "pipe",
  });
}

test.beforeEach(() => resetTable());
test.afterEach(() => resetClock());

test("la bocina dice cada pago una sola vez, en orden, y no lee los viejos al reconectar", async ({
  browser,
}) => {
  // Con el reloj simulado se puede hacer viejo un aviso sin esperar un minuto.
  setClock(`${thursday} 12:00`);
  const lupita = await seedCustomer([["Abarrotes", 30_000]]);
  const chuy = await seedCustomer([["Garrafón", 14_050]]);
  const context = await browser.newContext();
  await withFakeVoice(context, [{ lang: "en-US" }, { lang: "es-MX" }]);
  const page = await context.newPage();
  await signIn(page, "empleado");

  // Sin un toque el navegador no deja sonar: la aplicación lo pide.
  await page.getByRole("button", { name: "Activar la bocina" }).click();
  await expect(page.getByRole("button", { name: "Activar la bocina" })).toHaveCount(0);

  // Un cambio de pantalla dentro de la aplicación no pierde la activación; recargar sí.
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("link", { name: "Ajustes" }).click();
  const ajustes = page.getByRole("region", { name: "Bocina de cobros" });
  await expect(ajustes.getByText("Bocina encendida: cada pago suena aquí")).toBeVisible();
  await expect(page.getByText(/Si la bocina no lo dijo/)).toHaveCount(0);
  // El valor inicial dice solo el monto.
  await expect(ajustes.getByRole("switch", { name: /Decir el nombre del cliente/ })).not.toBeChecked();
  await ajustes.getByRole("button", { name: "Probar la bocina" }).click();
  expect(await said(page)).toEqual(["Pago recibido. Cien pesos."]);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);

  await ajustes.getByRole("link", { name: /Abrir el modo mostrador/ }).click();
  await expect(page.getByRole("heading", { name: "Modo mostrador" })).toBeAttached();
  // Pantalla sin navegación, sin saldos ni totales.
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByText("Hoy todavía no llega ningún pago.")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Bocina encendida" })).toBeVisible();

  // Dos pagos seguidos: un abono de Lupita y el total de Chuy, en ese orden.
  payWithSimulator(await charge(lupita, 10_000));
  payWithSimulator(await charge(chuy));
  await expect.poll(() => said(page)).toEqual([
    "Pago recibido. Cien pesos.",
    "Abono recibido. Cien pesos.",
    "Pago recibido. Ciento cuarenta pesos con cincuenta centavos.",
  ]);
  const ultimo = page.getByRole("region", { name: "Último pago" });
  await expect(ultimo).toContainText(`${chuy.firstName} pagó`);
  await expect(ultimo).toContainText("$140.50");
  const anteriores = page.getByRole("region", { name: "Los anteriores" });
  await expect(anteriores.getByRole("listitem")).toHaveCount(1);
  await expect(anteriores.getByRole("listitem")).toContainText(`${lupita.firstName} abonó`);
  // Lo que Lupita sigue debiendo no aparece en ninguna parte.
  await expect(page.getByText("$200.00")).toHaveCount(0);
  const axeMostrador = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(axeMostrador.violations.map((violation) => violation.id)).toEqual([]);

  // Se va la conexión, llega un pago y pasan dos minutos: al volver se muestra y no se lee.
  await context.setOffline(true);
  await expect(page.getByRole("status").filter({ hasText: "Bocina en pausa: revisa la lista" })).toBeVisible();
  payWithSimulator(await charge(lupita, 5_000));
  setClock(`${thursday} 12:03`);
  await context.setOffline(false);
  await expect(ultimo).toContainText(`${lupita.firstName} abonó`);
  await expect(ultimo).toContainText("$50.00");
  await expect(page.getByRole("status").filter({ hasText: "Bocina encendida" })).toBeVisible();
  expect(await said(page)).toHaveLength(3);

  // Al recargar, el servidor vuelve a entregar los avisos de hoy: se ven, pero nadie los repite.
  await page.reload();
  await expect(anteriores.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "Activar la bocina" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Bocina encendida" })).toBeVisible();
  // Uno nuevo sí se dice, una vez, con el nombre si quien usa el dispositivo lo activó.
  await page.evaluate(() => window.localStorage.setItem("fiado.bocina.nombre", "on"));
  payWithSimulator(await charge(lupita, 5_000));
  await expect.poll(() => said(page)).toEqual([`Pago recibido. ${lupita.firstName} abonó cincuenta pesos.`]);
  await page.waitForTimeout(3_000); // otra vuelta de consulta: no lo repite
  expect(await said(page)).toHaveLength(1);

  await page.getByRole("link", { name: "Salir del modo mostrador" }).click();
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeVisible();
  expect((await account(lupita.id)).customer.balanceCents).toBe(10_000);
});

test("sin voz en español suena la campanita, y un pago por revisar no se lee", async ({ browser }) => {
  const lupita = await seedCustomer([["Abarrotes", 30_000]]);
  const context = await browser.newContext();
  await withFakeVoice(context, [{ lang: "en-US" }, { lang: "fr-FR" }]);
  // Las campanitas se cuentan por los osciladores que arranca la aplicación.
  await context.addInitScript(() => {
    const tones: number[] = [];
    (window as unknown as { __tonos: number[] }).__tonos = tones;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when?: number) {
      tones.push(Math.round(this.frequency.value));
      return start.call(this, when);
    };
  });
  const tones = (page: Page) => page.evaluate(() => (window as unknown as { __tonos: number[] }).__tonos);
  const page = await context.newPage();
  await signIn(page, "dueña");
  await page.getByRole("button", { name: "Activar la bocina" }).click();
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("link", { name: "Ajustes" }).click();
  await expect(page.getByText("Este teléfono no tiene voz en español: sonará la campanita.")).toBeVisible();
  const before = (await tones(page)).length;

  payWithSimulator(await charge(lupita, 10_000));
  await expect(page.getByRole("status").filter({ hasText: `${lupita.name} pagó` })).toBeVisible();
  await expect.poll(async () => (await tones(page)).slice(before)).toEqual([880, 1319]);
  expect(await said(page)).toEqual([]);

  // Un pago con monto distinto queda «Por revisar»: aviso propio, otro sonido y nada en voz alta.
  emit("wrong-amount", await charge(lupita, 5_000));
  const aviso = page.getByRole("link", { name: /Llegó un pago de \$.* que hay que revisar/ });
  await expect(aviso).toBeVisible();
  await expect.poll(async () => (await tones(page)).slice(before + 2)).toEqual([392, 294]);
  expect(await said(page)).toEqual([]);
  await aviso.click();
  await expect(page.getByRole("heading", { name: "Por revisar" })).toBeVisible();
  // El caso dice de cuánto era el cobro y lleva a la cuenta, donde el cobro ya no está «esperando».
  await expect(page.getByText("el cobro era de $50.00")).toBeVisible();
  await page.getByRole("link", { name: `Ver la cuenta de ${lupita.firstName}` }).click();
  await expect(page.getByRole("heading", { name: lupita.firstName, exact: true })).toBeVisible();
  await page.getByRole("link", { name: /Llegó un pago por revisar/ }).click();
  await expect(page.getByRole("heading", { name: "Por revisar" })).toBeVisible();

  // En silencio no suena nada, y la pantalla lo dice.
  await page.getByRole("link", { name: "Volver al corte" }).click();
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("link", { name: "Ajustes" }).click();
  const ajustes = page.getByRole("region", { name: "Bocina de cobros" });
  await ajustes.getByRole("button", { name: /Cuando llega un pago/ }).click();
  await page.getByRole("dialog", { name: "Cuando llega un pago" }).getByRole("radio", { name: "Silencio" }).click();
  await expect(ajustes.getByText("Bocina en pausa: revisa la lista")).toBeVisible();
  const quiet = (await tones(page)).length;
  payWithSimulator(await charge(lupita, 5_000));
  await expect(page.getByRole("status").filter({ hasText: `${lupita.name} pagó` })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect((await tones(page)).length).toBe(quiet);
});
