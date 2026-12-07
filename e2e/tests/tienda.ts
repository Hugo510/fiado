/** Apoyos de los recorridos: datos ficticios por la API local y pagos del simulador. */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

const ROOT = path.resolve(__dirname, "..", "..");
const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;

export type Who = "dueña" | "empleado";
const TOKENS: Record<Who, string> = { dueña: "dev-owner", empleado: "dev-employee" };

async function api<T>(who: Who, method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKENS[who]}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

export interface Seeded {
  readonly id: string;
  readonly name: string;
  readonly firstName: string;
  readonly debtIds: readonly string[];
}

let sequence = 0;

/**
 * Un cliente ficticio con sus notas, de la más vieja a la más nueva. Cada
 * prueba usa un cliente propio, así no dependen de lo que ya haya en la tabla.
 */
export async function seedCustomer(
  notes: ReadonlyArray<readonly [concept: string, cents: number]>,
): Promise<Seeded> {
  sequence += 1;
  const tag = `${Date.now().toString(36)}${sequence}`.toUpperCase();
  const firstName = `Lupita${tag}`;
  const name = `${firstName} Ficticia`;
  const phone = `55${String(Date.now() + sequence).slice(-8)}`;
  const { customer } = await api<{ customer: { id: string } }>("dueña", "POST", "/api/customers", {
    name,
    phone,
    consent: true,
  });
  const debtIds: string[] = [];
  for (const [concept, amountCents] of notes) {
    const { debt } = await api<{ debt: { id: string } }>("empleado", "POST", "/api/debts", {
      customerId: customer.id,
      concept,
      amountCents,
    });
    debtIds.push(debt.id);
    // La antigüedad de una nota se mide en segundos: que no empaten.
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
  return { id: customer.id, name, firstName, debtIds };
}

export async function account(customerId: string) {
  return api<{
    customer: { balanceCents: number; reservedCents: number; availableCents: number };
    debts: { id: string; status: string; paidCents: number; remainingCents: number }[];
    pendingCharges: { id: string }[];
  }>("dueña", "GET", `/api/customers/${customerId}/debts`);
}

/** El simulador "paga" el cobro y manda a la API local su aviso firmado, como lo haría pey. */
export function payWithSimulator(chargeId: string): void {
  execFileSync(
    process.execPath,
    ["scripts/py.mjs", "-m", "fiado_local.emit", "normal", "--charge", chargeId],
    { cwd: ROOT, stdio: "pipe" },
  );
}

/** El banco entrega el pago cuando el cobro ya venció o se canceló en Fiado. */
export function payLateWithSimulator(chargeId: string): void {
  execFileSync(
    process.execPath,
    ["scripts/py.mjs", "-m", "fiado_local.emit", "late-payment", "--charge", chargeId],
    { cwd: ROOT, stdio: "pipe" },
  );
}

export async function receiptsOf(customerId: string) {
  return api<{
    receipts: { id: string; folio: string; amountCents: number; late: boolean; appliedAs: string }[];
    nextCursor: string | null;
  }>("dueña", "GET", `/api/customers/${customerId}/receipts`);
}

/** Un navegador aparte, con su propia sesión: otro dispositivo de la tienda. */
export async function device(browser: Browser, who: Who): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/entrar/");
  await page.getByRole("button", { name: new RegExp(`Entrar como ${who}`, "i") }).click();
  await expect(page.getByRole("heading", { name: "Libreta" })).toBeAttached();
  return { context, page };
}

export async function openCustomer(page: Page, customer: Seeded): Promise<void> {
  await page.goto(`/cliente/?id=${encodeURIComponent(customer.id)}`);
  await expect(page.getByRole("heading", { name: customer.name })).toBeVisible();
}

export function chargeIdOf(page: Page): string {
  const id = new URL(page.url()).searchParams.get("id");
  if (!id) throw new Error("La pantalla no es la de un cobro");
  return id;
}

/** Deja armada una falla del simulador de pey para la siguiente llamada de la aplicación. */
export function armSimulator(fault: "push-rejected" | "rate-limited", times = 1): void {
  execFileSync(
    process.execPath,
    ["scripts/py.mjs", "-m", "fiado_local.emit", fault, "--times", String(times)],
    { cwd: ROOT, stdio: "pipe" },
  );
}

/** El enlace de Mi cuenta de un cliente, como lo copiaría el tendero. */
export async function accountLink(customerId: string): Promise<string> {
  const { link } = await api<{ link: { path: string } }>(
    "empleado",
    "GET",
    `/api/customers/${customerId}/link`,
  );
  return link.path;
}
