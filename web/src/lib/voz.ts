/**
 * La «Voz de Fiado»: los pagos dichos con audios pregrabados. Aquí vive el
 * catálogo de clips y la función que arma, con ellos, la frase de un monto.
 * Todo son funciones puras, sin navegador: las usan la aplicación, las pruebas
 * y el script que genera los audios (`npm run voz`).
 *
 * Los números se graban como se dicen delante de «pesos», «centavos» o «mil»:
 * «un», «veintiún», «treinta y un». En un monto nunca hace falta «uno».
 */

/** La carpeta de los audios dentro de /voz/. */
export const VOICE_PACK = "fiado";
export const VOICE_MANIFEST_PATH = `/voz/${VOICE_PACK}/manifest.json`;

/** No es un clip: es el respiro corto entre dos frases. */
export const PAUSE = "pausa";

/** El mayor monto que se arma con clips: $999,999.99. Arriba de eso no se dice a medias. */
export const MAX_CLIP_CENTS = 99_999_999;

const UNITS = [
  "", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez",
  "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho",
  "diecinueve", "veinte", "veintiún", "veintidós", "veintitrés", "veinticuatro", "veinticinco",
  "veintiséis", "veintisiete", "veintiocho", "veintinueve",
]; // prettier-ignore
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"]; // prettier-ignore
const HUNDREDS = [
  "", "", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos",
  "setecientos", "ochocientos", "novecientos",
]; // prettier-ignore

/** De 1 a 99, como se dice delante de un sustantivo masculino. */
function numberText(value: number): string {
  if (value < 30) return UNITS[value];
  const unit = value % 10;
  const tens = TENS[Math.floor(value / 10)];
  return unit === 0 ? tens : `${tens} y ${UNITS[unit]}`;
}

/** Frases completas. Las que no arman montos quedan listas para los demás avisos. */
const PHRASES: Readonly<Record<string, string>> = {
  recibiste: "Recibiste",
  "pago-recibido": "Pago recibido.",
  "abono-recibido": "Abono recibido.",
  "pago-de-demostracion": "Pago de demostración.",
  "nota-saldada": "Nota saldada.",
  "se-pago-por-fuera": "Se pagó por fuera.",
  "hoy-cobraste": "Hoy cobraste",
  "cobro-enviado": "Cobro enviado.",
  "pago-por-revisar": "Pago por revisar.",
};

function buildCatalog(): Record<string, string> {
  const clips: Record<string, string> = { ...PHRASES };
  for (let value = 1; value <= 99; value += 1) clips[`n-${value}`] = numberText(value);
  clips.cien = "cien";
  clips.ciento = "ciento";
  for (let hundreds = 2; hundreds <= 9; hundreds += 1) clips[`c-${hundreds}00`] = HUNDREDS[hundreds];
  clips.mil = "mil";
  clips.peso = "peso";
  clips.pesos = "pesos";
  clips.con = "con";
  clips.centavo = "centavo";
  clips.centavos = "centavos";
  return clips;
}

/** Todos los clips que hay que grabar: identificador y lo que dice cada uno. */
export const CLIP_TEXTS: Readonly<Record<string, string>> = buildCatalog();
export const CLIP_IDS: readonly string[] = Object.keys(CLIP_TEXTS);

/** De 1 a 999: «cien», «ciento un», «trescientos cuarenta y cinco». */
function belowThousand(value: number): string[] {
  if (value === 100) return ["cien"];
  const clips: string[] = [];
  const hundreds = Math.floor(value / 100);
  if (hundreds === 1) clips.push("ciento");
  else if (hundreds > 1) clips.push(`c-${hundreds}00`);
  const rest = value % 100;
  if (rest > 0) clips.push(`n-${rest}`);
  return clips;
}

/** De 1 a 999,999: «mil», «veintiún mil», «doce mil trescientos cuarenta y cinco». */
function count(value: number): string[] {
  const thousands = Math.floor(value / 1000);
  const rest = value % 1000;
  const clips: string[] = [];
  if (thousands === 1) clips.push("mil");
  else if (thousands > 1) clips.push(...belowThousand(thousands), "mil");
  if (rest > 0) clips.push(...belowThousand(rest));
  return clips;
}

/**
 * Un monto en centavos enteros como lista de clips, en el orden en que suenan:
 * 8550 → «ochenta y cinco» «pesos» «con» «cincuenta» «centavos».
 * Devuelve null si el monto no se puede armar (cero, negativo, con fracción o
 * de un millón de pesos para arriba): entonces lo dice la voz del teléfono.
 */
export function amountClips(cents: number): string[] | null {
  if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_CLIP_CENTS) return null;
  const pesos = Math.floor(cents / 100);
  const centavos = cents % 100;
  const centavosClips = centavos === 0 ? [] : [`n-${centavos}`, centavos === 1 ? "centavo" : "centavos"];
  if (pesos === 0) return centavosClips;
  const pesosClips = [...count(pesos), pesos === 1 ? "peso" : "pesos"];
  return centavos === 0 ? pesosClips : [...pesosClips, "con", ...centavosClips];
}

/** Lo que la voz necesita saber de un pago. El nombre del cliente no se pregraba. */
export interface ClipPayment {
  readonly amountCents: number;
  /** Fue un abono: el cliente sigue debiendo. */
  readonly partial?: boolean;
  /** Pago simulado de la tienda de demostración: nunca se anuncia como recibido. */
  readonly demo?: boolean;
}

/**
 * Los clips de un pago: «Recibiste ochenta y cinco pesos con cincuenta centavos».
 * Un abono y un pago de demostración se anuncian como tales, con un respiro
 * antes del monto. Si el monto no se puede armar, solo se dice que llegó.
 */
export function paymentClips(payment: ClipPayment): string[] {
  const amount = amountClips(payment.amountCents);
  if (payment.demo) return amount ? ["pago-de-demostracion", PAUSE, ...amount] : ["pago-de-demostracion"];
  if (!amount) return [payment.partial ? "abono-recibido" : "pago-recibido"];
  return payment.partial ? ["abono-recibido", PAUSE, ...amount] : ["recibiste", ...amount];
}

/** Lo que dice una lista de clips, en texto: para pruebas y para leerlo en pantalla. */
export function clipsText(clips: readonly string[]): string {
  return clips
    .filter((clip) => clip !== PAUSE)
    .map((clip) => {
      const text = CLIP_TEXTS[clip];
      if (text === undefined) throw new RangeError(`No existe el clip ${clip}`);
      return text;
    })
    .join(" ");
}

export interface VoiceManifest {
  /** Nombre de archivo de cada clip, relativo a la carpeta del manifiesto. */
  readonly clips: Readonly<Record<string, { readonly file: string }>>;
}

/**
 * El interruptor de la Voz de Fiado: un manifiesto sirve solo si trae todos los
 * clips del catálogo. Con uno incompleto, o sin manifiesto, habla el teléfono.
 */
export function manifestIsComplete(manifest: unknown): manifest is VoiceManifest {
  if (typeof manifest !== "object" || manifest === null) return false;
  const clips = (manifest as { clips?: unknown }).clips;
  if (typeof clips !== "object" || clips === null) return false;
  return CLIP_IDS.every((id) => {
    const file = (clips as Record<string, { file?: unknown } | undefined>)[id]?.file;
    // Solo nombres de archivo simples: nada de rutas ni de otros sitios.
    return typeof file === "string" && /^[a-z0-9][a-z0-9._-]*$/i.test(file);
  });
}
