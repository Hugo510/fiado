import { defineConfig } from "@playwright/test";

/**
 * Prueba de humo contra la tienda desplegada (`npm run humo:prod`). No arranca
 * nada local: abre el sitio real, con navegador visible y ventana de teléfono,
 * y se detiene dos veces para que una persona pague un centavo con su banco.
 *
 * Sin trazas ni video: las pantallas de entrar no deben quedar grabadas.
 */
export default defineConfig({
  testDir: "./humo",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 3 * 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  outputDir: "test-results-humo",
  use: {
    headless: false,
    viewport: { width: 375, height: 812 },
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    trace: "off",
    video: "off",
    screenshot: "off",
    launchOptions: {
      // La ventana sigue «visible» para la página aunque otra la tape: así la
      // pantalla del cobro no deja de consultar mientras la persona paga.
      args: [
        "--disable-features=CalculateNativeWinOcclusion",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
      ],
    },
  },
  projects: [{ name: "produccion", use: { browserName: "chromium" } }],
});
