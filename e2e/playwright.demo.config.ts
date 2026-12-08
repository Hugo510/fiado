import { defineConfig, devices } from "@playwright/test";

const WEB_PORT = Number(process.env.DEMO_WEB_PORT ?? 3100);
const API_PORT = Number(process.env.DEMO_API_PORT ?? 8788);

/**
 * El recorrido del jurado, contra un segundo entorno local: la tienda de
 * demostración (`npm run dev:demo`), con `DEMO_MODE`, su propia tabla y sus
 * propios puertos. Arranca recién sembrada. Nunca toca pey real.
 */
export default defineConfig({
  testDir: "./demo",
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report-demo" }]] : "list",
  outputDir: "test-results-demo",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "telefono", use: { ...devices["Pixel 7"] } }],
  webServer: {
    command: "node scripts/dev.mjs --no-docker --demo",
    cwd: "..",
    url: `http://localhost:${WEB_PORT}/entrar/`,
    name: "Fiado, tienda de demostración",
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    env: { FIADO_E2E: "1" },
  },
  metadata: { apiUrl: `http://localhost:${API_PORT}` },
});
