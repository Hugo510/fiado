// Gráficos del video (portada, títulos, subtítulos, diagrama): páginas HTML con
// la marca, fotografiadas con el navegador sin ventana. Los archivos se sirven
// desde el disco bajo un origen ficticio; no se pide nada a internet.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "./navegador.mjs";
import { FUENTES, GRAFICOS, LIENZO, LOGO, MARCA, VIDEO } from "./rutas.mjs";

const ORIGEN = "http://video.fiado.example";
const TIPOS = { ".mjs": "text/javascript", ".js": "text/javascript", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const CARPETAS = {
  "/mermaid/": path.join(VIDEO, "node_modules", "mermaid", "dist"),
  "/fonts/": FUENTES,
};

export const ESTILO_BASE = `
  @font-face{font-family:Nunito;font-weight:700;src:url(${ORIGEN}/fonts/nunito-latin-700-normal.woff2) format("woff2")}
  @font-face{font-family:Nunito;font-weight:800;src:url(${ORIGEN}/fonts/nunito-latin-800-normal.woff2) format("woff2")}
  @font-face{font-family:Nunito;font-weight:900;src:url(${ORIGEN}/fonts/nunito-latin-900-normal.woff2) format("woff2")}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:100%;height:100%}
  body{font-family:Nunito,sans-serif;font-weight:700;color:${MARCA.tinta};background:transparent}
`;

export const LOGO_SVG = readFileSync(LOGO, "utf8");

export async function abrirEstudio() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: LIENZO.width, height: LIENZO.height } });
  await context.route(`${ORIGEN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><html><head></head><body></body></html>" });
    for (const [prefijo, carpeta] of Object.entries(CARPETAS)) {
      if (!pathname.startsWith(prefijo)) continue;
      const archivo = path.join(carpeta, path.normalize(pathname.slice(prefijo.length)));
      if (!archivo.startsWith(carpeta)) break;
      try {
        return await route.fulfill({ contentType: TIPOS[path.extname(archivo)] ?? "application/octet-stream", body: readFileSync(archivo) });
      } catch {
        break;
      }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  const page = await context.newPage();
  await page.goto(`${ORIGEN}/`);
  mkdirSync(GRAFICOS, { recursive: true });
  return {
    page,
    /** Pinta el HTML en la página y lo guarda como PNG. Con `transparente`, sin fondo. */
    async foto(nombre, html, { transparente = false, estilo = "", recorte } = {}) {
      await page.setContent(
        `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><style>${ESTILO_BASE}${estilo}</style></head><body>${html}</body></html>`,
      );
      await page.evaluate(() => document.fonts.ready);
      const archivo = path.join(GRAFICOS, `${nombre}.png`);
      await page.screenshot({ path: archivo, omitBackground: transparente, clip: recorte });
      return archivo;
    },
    cerrar: () => browser.close(),
  };
}
