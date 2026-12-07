import { defineConfig, devices } from "@playwright/test";

const WEB_PORT = Number(process.env.LOCAL_WEB_PORT ?? 3000);
const API_PORT = Number(process.env.LOCAL_API_PORT ?? 8787);

/**
 * Recorridos de punta a punta contra el entorno local: API con los mismos
 * handlers que Lambda, DynamoDB Local y el simulador de pey. Nunca toca pey real.
 *
 * `npm run dev` debe poder arrancar: DynamoDB Local en marcha (Docker) y las
 * dependencias de services/ y web/ instaladas. Si el entorno ya está corriendo,
 * se reutiliza.
 */
export default defineConfig({
  testDir: "./tests",
  // Los recorridos comparten la tabla local: uno a la vez.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "telefono", use: { ...devices["Pixel 7"] } }],
  webServer: {
    // Docker no hace falta aquí: en CI y en este comando DynamoDB Local ya corre aparte.
    command: "node scripts/dev.mjs --no-docker",
    cwd: "..",
    url: `http://localhost:${WEB_PORT}/entrar/`,
    name: "Fiado local",
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    env: { FIADO_E2E: "1" },
  },
  metadata: { apiUrl: `http://localhost:${API_PORT}` },
});
