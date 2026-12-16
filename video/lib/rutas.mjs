// Rutas y constantes del video de entrega. Nada de aquí es secreto.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VIDEO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = path.resolve(VIDEO, "..");
export const SALIDA = path.join(VIDEO, "salida");
export const TOMAS = path.join(SALIDA, "tomas");
export const AUDIOS = path.join(SALIDA, "audios");
export const GRAFICOS = path.join(SALIDA, "graficos");
export const TRABAJO = path.join(SALIDA, "trabajo");
export const FUENTES = path.join(REPO, "web", "public", "fonts");
export const VOZ_BOCINA = path.join(REPO, "web", "public", "voz", "fiado");
export const LOGO = path.join(REPO, "web", "src", "assets", "marca", "fiado-logo.svg");

export const SITIO = (process.env.FIADO_PROD_URL ?? "https://d13kt09jtd9l2z.cloudfront.net").replace(/\/$/, "");
export const CUENTA_DUENA = "duena@jurado.fiado.example";
export const CUENTA_EMPLEADO = "empleado@jurado.fiado.example";
/** Fuera del repositorio. Solo se lee; nunca se imprime ni se copia. */
export const ARCHIVO_CUENTAS =
  process.env.FIADO_CUENTAS ?? path.resolve(REPO, "..", "fiado-secretos", "cuentas.txt");

export const MARCA = { blanco: "#ffffff", paprika: "#d2440d", tinta: "#1f1a17" };
export const TELEFONO = { width: 390, height: 844, deviceScaleFactor: 3 };
export const LIENZO = { width: 1920, height: 1080, fps: 30 };
