/**
 * La bocina de cobros, sin navegador: el monto en palabras, la frase de cada
 * pago y qué avisos toca decir. Todo son funciones puras, con su tabla de casos.
 */

const UNITS = [
  "cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez",
  "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho",
  "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco",
  "veintiséis", "veintisiete", "veintiocho", "veintinueve",
]; // prettier-ignore
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"]; // prettier-ignore
const HUNDREDS = [
  "", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos",
  "setecientos", "ochocientos", "novecientos",
]; // prettier-ignore

/** El mayor monto que la bocina sabe decir: $999,999,999.99. */
export const MAX_SPOKEN_CENTS = 99_999_999_999;

/** De 1 a 999, en masculino y sin apocopar: «veintiuno», «ciento uno». */
function belowThousand(value: number): string {
  if (value === 100) return "cien";
  const words: string[] = [];
  if (value >= 100) words.push(HUNDREDS[Math.floor(value / 100)]);
  const rest = value % 100;
  if (rest > 0 && rest < 30) words.push(UNITS[rest]);
  else if (rest >= 30) {
    const unit = rest % 10;
    words.push(unit === 0 ? TENS[Math.floor(rest / 10)] : `${TENS[Math.floor(rest / 10)]} y ${UNITS[unit]}`);
  }
  return words.join(" ");
}

/** Antes de «pesos», «centavos», «mil» o «millones»: «un», «veintiún», «treinta y un». */
function shortened(words: string): string {
  if (words.endsWith("veintiuno")) return `${words.slice(0, -"veintiuno".length)}veintiún`;
  if (words.endsWith("uno")) return words.slice(0, -1);
  return words;
}

/** Un entero de 0 a 999,999,999 listo para ir delante de un sustantivo masculino. */
function countInWords(value: number): string {
  if (value === 0) return "cero";
  const millions = Math.floor(value / 1_000_000);
  const thousands = Math.floor((value % 1_000_000) / 1000);
  const rest = value % 1000;
  const words: string[] = [];
  if (millions === 1) words.push("un millón");
  else if (millions > 1) words.push(`${shortened(belowThousand(millions))} millones`);
  if (thousands === 1) words.push("mil");
  else if (thousands > 1) words.push(`${shortened(belowThousand(thousands))} mil`);
  if (rest > 0) words.push(shortened(belowThousand(rest)));
  return words.join(" ");
}

/**
 * Un monto en centavos enteros, como se dice en México: «cien pesos»,
 * «ciento cuarenta pesos con cincuenta centavos», «un millón de pesos».
 * Fuera de rango (negativo, con fracción o mayor a $999,999,999.99) lanza error:
 * la bocina nunca dice un monto a medias.
 */
export function amountInWords(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_SPOKEN_CENTS) {
    throw new RangeError("El monto no se puede decir en palabras");
  }
  const pesos = Math.floor(cents / 100);
  const centavos = cents % 100;
  const centavosWords =
    centavos === 0 ? "" : `${countInWords(centavos)} ${centavos === 1 ? "centavo" : "centavos"}`;
  if (pesos === 0 && centavos > 0) return centavosWords;
  // «un millón de pesos», «dos millones de pesos»; pero «un millón quinientos mil pesos».
  const exactMillions = pesos > 0 && pesos % 1_000_000 === 0;
  const pesosWords = `${countInWords(pesos)}${exactMillions ? " de" : ""} ${pesos === 1 ? "peso" : "pesos"}`;
  return centavos === 0 ? pesosWords : `${pesosWords} con ${centavosWords}`;
}

/** Lo que la bocina necesita saber de un aviso de mostrador. */
export interface SpokenPayment {
  readonly customerName: string;
  readonly amountCents: number;
  /** Fue un abono: el cliente sigue debiendo. */
  readonly partial?: boolean;
  /** Pago simulado de la tienda de demostración. */
  readonly demo?: boolean;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** El nombre de pila, que es lo que se dice en voz alta junto a la caja. */
export function spokenName(customerName: string): string {
  return customerName.trim().split(/\s+/)[0] ?? "";
}

/**
 * La frase de un pago. Con nombre: «Pago recibido. Lupita pagó cien pesos.»
 * Solo el monto, que es el valor inicial: «Pago recibido. Cien pesos.»
 * Un pago simulado nunca se anuncia como recibido: «Pago de demostración. …».
 */
export function paymentPhrase(payment: SpokenPayment, sayName: boolean): string {
  const amount = amountInWords(payment.amountCents);
  const opening = payment.demo
    ? "Pago de demostración."
    : payment.partial && !sayName
      ? "Abono recibido."
      : "Pago recibido.";
  if (!sayName) return `${opening} ${capitalized(amount)}.`;
  const who = spokenName(payment.customerName) || "Un cliente";
  return `${opening} ${who} ${payment.partial ? "abonó" : "pagó"} ${amount}.`;
}

/** La bocina no lee avisos más viejos que esto, medido contra la hora del servidor. */
export const MAX_SPOKEN_AGE_SECONDS = 60;

/** Avisos que son un pago aplicado: lo único que la bocina dice en voz alta. */
export const PAID_EVENT_TYPES: ReadonlySet<string> = new Set(["CHARGE_PAID", "LATE_PAYMENT_APPLIED"]);
/** Un pago que se guardó en «Por revisar»: suena distinto y no se lee. */
export const HELD_EVENT_TYPE = "PAYMENT_HELD";

export interface Announceable {
  readonly cursor: string;
  readonly type: string;
  readonly createdAt: number;
}

/**
 * De los avisos recibidos, los que toca decir, en orden: pagos aplicados que
 * este dispositivo todavía no anunció y con 60 segundos o menos según la hora
 * del servidor. Los demás se muestran sin leerse.
 */
export function toAnnounce<T extends Announceable>(
  events: readonly T[],
  serverNow: number,
  announced: ReadonlySet<string>,
): T[] {
  return events
    .filter((event) => PAID_EVENT_TYPES.has(event.type))
    .filter((event) => !announced.has(event.cursor))
    .filter((event) => serverNow - event.createdAt <= MAX_SPOKEN_AGE_SECONDS)
    .sort((a, b) => (a.cursor < b.cursor ? -1 : a.cursor > b.cursor ? 1 : 0));
}

/** Cuántos avisos ya atendidos recuerda cada dispositivo. Sobran para un minuto de pagos. */
export const ANNOUNCED_MEMORY = 200;

/**
 * La memoria de «una sola vez» de este dispositivo después de recibir unos
 * avisos: todo pago recibido queda atendido, se haya dicho o solo mostrado.
 */
export function rememberPaid(
  announced: readonly string[],
  events: readonly Announceable[],
  limit: number = ANNOUNCED_MEMORY,
): string[] {
  const known = new Set(announced);
  const added = events
    .filter((event) => PAID_EVENT_TYPES.has(event.type) && !known.has(event.cursor))
    .map((event) => event.cursor);
  return added.length === 0 ? [...announced] : [...announced, ...added].slice(-limit);
}

/** El cursor más nuevo entre el guardado y los avisos recibidos: nunca retrocede. */
export function newestCursor(current: string | null, events: readonly Announceable[]): string | null {
  return events.reduce<string | null>(
    (newest, event) => (newest === null || event.cursor > newest ? event.cursor : newest),
    current,
  );
}

/** Segundos que cada consulta vuelve a pedir, por si un aviso se guardó con retraso. */
export const POLL_OVERLAP_SECONDS = 10;

/**
 * El `since` de la siguiente consulta: unos segundos antes del último aviso
 * visto. Los avisos se ordenan por segundo y luego por identificador, así que
 * uno guardado en el mismo segundo, o confirmado un instante tarde, puede
 * quedar «antes» del cursor; pedir con traslape y descartar los ya vistos
 * evita perderlo.
 */
export function sinceWithOverlap(cursor: string, seconds: number = POLL_OVERLAP_SECONDS): string {
  const moment = Date.parse(cursor.slice(0, 20));
  if (Number.isNaN(moment)) return cursor;
  return `${new Date(moment - seconds * 1000).toISOString().slice(0, 19)}Z`;
}

export interface VoiceLike {
  readonly lang: string;
  readonly localService?: boolean;
}

/**
 * La voz en español del teléfono: primero la de México, luego otra de América
 * y al final cualquier español; entre iguales, la instalada en el dispositivo.
 * Sin voz en español devuelve null y la bocina cae a la campanita.
 */
export function pickSpanishVoice<T extends VoiceLike>(voices: readonly T[]): T | null {
  const rank = (voice: T): number => {
    const lang = voice.lang.toLowerCase().replace("_", "-");
    if (lang !== "es" && !lang.startsWith("es-")) return -1;
    const region = lang === "es-mx" ? 3 : lang === "es-us" || lang === "es-419" ? 2 : 1;
    return region * 2 + (voice.localService ? 1 : 0);
  };
  return voices.reduce<T | null>((best, voice) => {
    const score = rank(voice);
    if (score < 0) return best;
    return best === null || score > rank(best) ? voice : best;
  }, null);
}

/** El `since` que trae los avisos desde que empezó el día en este dispositivo. */
export function startOfDayCursor(now: Date): string {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return `${start.toISOString().slice(0, 19)}Z`;
}

/** El modo mostrador enseña el último pago y los cinco anteriores. */
export const COUNTER_LIST_SIZE = 6;

/**
 * Lo que enseña el modo mostrador: los pagos y casos por revisar de hoy y los
 * que llegaron en esta sesión, sin repetir, del más nuevo al más viejo. Las
 * notas en duda no entran: esa pantalla la puede ver cualquiera.
 */
export function counterList<T extends Announceable>(
  history: readonly T[],
  live: readonly T[],
  size: number = COUNTER_LIST_SIZE,
): T[] {
  const byCursor = new Map<string, T>();
  for (const event of [...history, ...live]) {
    if (PAID_EVENT_TYPES.has(event.type) || event.type === HELD_EVENT_TYPE) {
      byCursor.set(event.cursor, event);
    }
  }
  return [...byCursor.values()]
    .sort((a, b) => (a.cursor < b.cursor ? 1 : a.cursor > b.cursor ? -1 : 0))
    .slice(0, size);
}
