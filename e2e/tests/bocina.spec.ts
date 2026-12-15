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
import { CLIP_IDS } from "../../web/src/lib/voz";

/**
 * La bocina de cobros y el modo mostrador. El navegador de la prueba no tiene
 * voz: se le pone una de mentira, en español de México, que solo apunta lo que
 * le piden decir. Así se comprueba qué se dice, en qué orden y cuántas veces.
 */

const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;
const { thursday } = pastThursdayAndFriday();

async function withFakeVoice(context: BrowserContext, voices: { lang: string }[]): Promise<void> {
  // Sin audios de la Voz de Fiado, que es el interruptor: habla la voz del teléfono.
  // Un recorrido que sí los quiere los pone después con withFiadoVoice.
  await context.route("**/voz/**", (route) => route.fulfill({ status: 404, body: "" }));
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

/** Un WAV de 60 ms con un tono: lo mínimo que el navegador sabe descifrar. */
function shortWav(): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * 0.06);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // un canal
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  }
  return wav;
}

/**
 * Pone los audios de la Voz de Fiado: un manifiesto con todo el catálogo y un
 * audio corto por clip. La aplicación avisa qué clips pidió reproducir con el
 * evento «fiado:bocina»; aquí se apuntan para comprobar la secuencia, no el audio.
 */
async function withFiadoVoice(context: BrowserContext): Promise<void> {
  const manifest = { clips: Object.fromEntries(CLIP_IDS.map((id) => [id, { file: `${id}.mp3` }])) };
  const audio = shortWav();
  await context.route("**/voz/fiado/**", (route) =>
    route.request().url().endsWith("/manifest.json")
      ? route.fulfill({ json: manifest })
      : route.fulfill({ contentType: "audio/wav", body: audio }),
  );
  await context.addInitScript(() => {
    const played: string[][] = [];
    (window as unknown as { __clips: string[][] }).__clips = played;
    window.addEventListener("fiado:bocina", (event) => {
      played.push((event as CustomEvent<{ clips: string[] }>).detail.clips);
    });
  });
}

const played = (page: Page) => page.evaluate(() => (window as unknown as { __clips: string[][] }).__clips);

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
  // Sin los audios de la Voz de Fiado no hay voz que elegir: habla el teléfono.
  await expect(ajustes.getByRole("button", { name: /Con qué voz/ })).toHaveCount(0);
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

test("con la Voz de Fiado, cada pago suena con sus clips pregrabados, en orden", async ({ browser }) => {
  const chela = await seedCustomer([["Pan", 8_550]]);
  const beto = await seedCustomer([["Leche", 30_000]]);
  const context = await browser.newContext();
  await withFakeVoice(context, [{ lang: "es-MX" }]);
  await withFiadoVoice(context);
  const page = await context.newPage();
  await signIn(page, "empleado");
  await page.getByRole("button", { name: "Activar la bocina" }).click();
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("link", { name: "Ajustes" }).click();

  // Los audios están: Ajustes ofrece las dos voces y la de Fiado es la inicial.
  const ajustes = page.getByRole("region", { name: "Bocina de cobros" });
  const voz = ajustes.getByRole("button", { name: /Con qué voz/ });
  await expect(voz).toContainText("Voz de Fiado");
  await expect(ajustes.getByText("Dice solo el monto: «Recibiste cien pesos».")).toBeVisible();
  await ajustes.getByRole("button", { name: "Probar la bocina" }).click();
  await expect.poll(() => played(page)).toEqual([["recibiste", "cien", "pesos"]]);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);

  // Un pago completo y un abono, seguidos: cada uno con su frase, sin mezclarse.
  payWithSimulator(await charge(chela));
  payWithSimulator(await charge(beto, 10_100));
  await expect.poll(() => played(page)).toEqual([
    ["recibiste", "cien", "pesos"],
    ["recibiste", "n-85", "pesos", "con", "n-50", "centavos"],
    ["abono-recibido", "pausa", "ciento", "n-1", "pesos"],
  ]);
  // La voz del teléfono no dijo nada: ni el monto ni el nombre.
  expect(await said(page)).toEqual([]);
  await page.waitForTimeout(3_000); // otra vuelta de consulta: no lo repite
  expect(await played(page)).toHaveLength(3);

  // Con «Voz del teléfono» todo vuelve a ser como antes.
  await voz.click();
  await page.getByRole("dialog", { name: "Con qué voz" }).getByRole("radio", { name: "Voz del teléfono" }).click();
  await expect(voz).toContainText("Voz del teléfono");
  await ajustes.getByRole("button", { name: "Probar la bocina" }).click();
  await expect.poll(() => said(page)).toEqual(["Pago recibido. Cien pesos."]);
  expect(await played(page)).toHaveLength(3);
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
