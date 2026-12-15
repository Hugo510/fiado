/**
 * Bitácora de la prueba de humo: qué pasó en cada paso, sus capturas y los
 * errores de consola. Vive en disco porque la prueba puede correrse por partes
 * (un paso por comando) y cada parte agrega lo suyo. Con ella se escribe
 * `reporte.md`. Aquí nunca entra una contraseña ni un enlace con token.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

const DIR = __dirname;
const CAPTURAS = path.join(DIR, "capturas");
const ESTADO = path.join(DIR, ".estado.json");
const REPORTE = path.join(DIR, "reporte.md");

type Resultado = "pasó" | "falló" | "se saltó";

interface Paso {
  titulo: string;
  resultado: Resultado;
  inicio: string;
  segundos: number;
  notas: string[];
  capturas: string[];
  consola: string[];
  error?: string;
}

interface Estado {
  sitio: string;
  pasos: Record<string, Paso>;
  /** Datos que un paso deja para los siguientes (ids, nunca secretos). */
  datos: Record<string, string>;
}

function leer(): Estado {
  if (!existsSync(ESTADO)) return { sitio: "", pasos: {}, datos: {} };
  return JSON.parse(readFileSync(ESTADO, "utf8")) as Estado;
}

function guardar(estado: Estado): void {
  writeFileSync(ESTADO, JSON.stringify(estado, null, 2), "utf8");
  writeFileSync(REPORTE, reporte(estado), "utf8");
}

/** Empieza una corrida nueva: se olvida la bitácora y las capturas anteriores. */
export function reiniciar(sitio: string): void {
  rmSync(CAPTURAS, { recursive: true, force: true });
  mkdirSync(CAPTURAS, { recursive: true });
  guardar({ sitio, pasos: {}, datos: {} });
}

export function dato(clave: string): string | undefined {
  return leer().datos[clave];
}

export function guardarDato(clave: string, valor: string): void {
  const estado = leer();
  estado.datos[clave] = valor;
  guardar(estado);
}

/** Si el paso c o el e fallaron, lo demás no corre. */
export function bloqueo(): string | null {
  const { pasos } = leer();
  for (const id of ["c", "e"]) {
    if (pasos[id]?.resultado === "falló") return `El paso ${id} falló: no se sigue con el resto.`;
  }
  return null;
}

/** Quita de un texto lo que no debe quedar escrito: tokens de enlaces y cabeceras. */
function limpio(texto: string): string {
  return texto
    .replace(/#(t|r)=[^\s"')]+/g, "#$1=…")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "…")
    .slice(0, 1200);
}

export interface Bitacora {
  nota(texto: string): void;
  captura(page: Page, nombre: string): Promise<void>;
  /** Anota en este paso los errores de consola y de la página. */
  vigilar(page: Page, quien: string): void;
  /** Errores de consola vistos en este paso hasta ahora. */
  consola(): readonly string[];
}

/**
 * Corre un paso y deja escrito cómo le fue. Si falla, guarda el error y lo
 * vuelve a lanzar para que Playwright lo marque.
 */
export async function paso(
  id: string,
  titulo: string,
  accion: (bitacora: Bitacora) => Promise<void>,
): Promise<void> {
  mkdirSync(CAPTURAS, { recursive: true });
  const inicio = Date.now();
  const actual: Paso = {
    titulo,
    resultado: "pasó",
    inicio: new Date(inicio).toISOString(),
    segundos: 0,
    notas: [],
    capturas: [],
    consola: [],
  };
  const paginas: Array<[Page, string]> = [];
  const bitacora: Bitacora = {
    nota: (texto) => {
      actual.notas.push(limpio(texto));
      console.log(`   [${id}] ${limpio(texto)}`);
    },
    captura: async (page, nombre) => {
      const seguro = nombre.normalize("NFD").replace(/[^\w-]+/g, "-");
      const archivo = `${id}-${String(actual.capturas.length + 1).padStart(2, "0")}-${seguro}.png`;
      // Las pantallas entran con una animación corta: la captura espera a que termine.
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(CAPTURAS, archivo) });
      actual.capturas.push(archivo);
    },
    vigilar: (page, quien) => {
      paginas.push([page, quien]);
      page.on("console", (message) => {
        if (message.type() === "error") actual.consola.push(limpio(`${quien}: ${message.text()}`));
      });
      page.on("pageerror", (error) => actual.consola.push(limpio(`${quien}: excepción: ${error.message}`)));
    },
    consola: () => actual.consola,
  };
  try {
    await accion(bitacora);
  } catch (error) {
    actual.resultado = "falló";
    actual.error = limpio(error instanceof Error ? error.message : String(error));
    for (const [page, quien] of paginas) {
      if (page.isClosed()) continue;
      await bitacora.captura(page, `fallo-${quien}`).catch(() => undefined);
    }
    throw error;
  } finally {
    actual.segundos = Math.round((Date.now() - inicio) / 1000);
    const estado = leer();
    estado.pasos[id] = actual;
    guardar(estado);
  }
}

export function saltar(id: string, titulo: string, motivo: string): void {
  const estado = leer();
  estado.pasos[id] = {
    titulo,
    resultado: "se saltó",
    inicio: new Date().toISOString(),
    segundos: 0,
    notas: [motivo],
    capturas: [],
    consola: [],
  };
  guardar(estado);
}

function reporte(estado: Estado): string {
  const pasos = Object.entries(estado.pasos);
  const lineas = [
    "# Prueba de humo en producción",
    "",
    `Sitio: ${estado.sitio || "(sin dato)"}. Ventana de 375 × 812, navegador visible.`,
    `Generado: ${new Date().toISOString()}. Este archivo lo escribe la prueba; no lleva contraseñas ni enlaces con token.`,
    "",
    "| Paso | Qué | Resultado | Duración |",
    "| --- | --- | --- | --- |",
    ...pasos.map(([id, p]) => `| ${id} | ${p.titulo} | ${p.resultado} | ${p.segundos} s |`),
    "",
  ];
  for (const [id, p] of pasos) {
    lineas.push(`## ${id}. ${p.titulo}`, "", `Resultado: **${p.resultado}** (${p.inicio}, ${p.segundos} s).`, "");
    if (p.error) lineas.push("Error:", "", "```", p.error, "```", "");
    for (const nota of p.notas) lineas.push(`- ${nota}`);
    if (p.notas.length) lineas.push("");
    lineas.push(
      p.consola.length
        ? `Errores de consola (${p.consola.length}):`
        : "Errores de consola: ninguno.",
      "",
    );
    if (p.consola.length) lineas.push("```", ...p.consola.slice(0, 20), "```", "");
    for (const captura of p.capturas) lineas.push(`![${captura}](capturas/${captura})`, "");
  }
  return lineas.join("\n");
}
