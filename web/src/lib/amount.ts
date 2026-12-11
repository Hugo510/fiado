/** Captura de montos con el teclado propio. Trabaja con texto, nunca con decimales binarios. */

export type AmountKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "del";

/** Hasta $99,999.99: cinco cifras enteras y dos centavos. */
const MAX_WHOLE_DIGITS = 5;

/** Lo que queda escrito después de tocar una tecla. La tecla que no cabe se ignora. */
export function pressAmountKey(buffer: string, key: AmountKey): string {
  if (key === "del") {
    // Borrar el punto regresa a los pesos con lo escrito intacto; un "0." que
    // puso el propio punto se va completo.
    const shorter = buffer.slice(0, -1);
    return shorter === "0" && buffer.endsWith(".") ? "" : shorter;
  }
  if (key === ".") return buffer.includes(".") ? buffer : `${buffer || "0"}.`;
  const [whole, fraction] = buffer.split(".");
  if (fraction !== undefined) return fraction.length >= 2 ? buffer : buffer + key;
  if (whole === "0") return key;
  return whole.length >= MAX_WHOLE_DIGITS ? buffer : buffer + key;
}

/** Qué parte se está escribiendo y qué falta, para pintar el cursor y los ceros sugeridos. */
export interface AmountEntry {
  /** Pesos con coma de miles; "0" cuando aún no hay nada. */
  readonly whole: string;
  /** Todavía no se escribe ningún peso: el "0" es solo una sugerencia. */
  readonly wholeIsHint: boolean;
  /** Ya se tocó el punto: lo que sigue son centavos. */
  readonly inCents: boolean;
  /** Los centavos ya escritos (0 a 2 cifras). */
  readonly centsTyped: string;
  /** Los ceros que completan los centavos y aún no se escriben. */
  readonly centsHint: string;
}

export function amountEntry(buffer: string): AmountEntry {
  const [whole = "", fraction] = buffer.split(".");
  const centsTyped = fraction ?? "";
  return {
    whole: Number(whole || "0").toLocaleString("en-US"),
    wholeIsHint: whole === "" || (whole === "0" && fraction === undefined),
    inCents: fraction !== undefined,
    centsTyped,
    centsHint: "0".repeat(2 - centsTyped.length),
  };
}

/** El monto en palabras para lectores de pantalla: "15 pesos con 50 centavos". */
export function spokenAmount(buffer: string): string {
  const [whole = "", fraction] = buffer.split(".");
  const pesos = Number(whole || "0");
  const cents = Number((fraction ?? "").padEnd(2, "0"));
  const pesosText = `${pesos.toLocaleString("en-US")} ${pesos === 1 ? "peso" : "pesos"}`;
  const centsText = `${cents} ${cents === 1 ? "centavo" : "centavos"}`;
  if (fraction === "") return `${pesosText}, escribe los centavos`;
  if (cents === 0) return pesosText;
  return pesos === 0 ? centsText : `${pesosText} con ${centsText}`;
}

/** Tecla del teclado propio que corresponde a una tecla física, si la hay. */
export function amountKeyFromKeyboard(key: string): AmountKey | null {
  if (/^\d$/.test(key)) return key as AmountKey;
  if (key === "." || key === ",") return ".";
  if (key === "Backspace") return "del";
  return null;
}
