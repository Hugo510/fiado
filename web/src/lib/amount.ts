/** Captura de montos con el teclado propio. Trabaja con texto, nunca con decimales binarios. */

export type AmountKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "del";

/** Hasta $99,999.99: cinco cifras enteras y dos centavos. */
const MAX_WHOLE_DIGITS = 5;

/** Lo que queda escrito después de tocar una tecla. La tecla que no cabe se ignora. */
export function pressAmountKey(buffer: string, key: AmountKey): string {
  if (key === "del") return buffer.slice(0, -1);
  if (key === ".") return buffer.includes(".") ? buffer : `${buffer || "0"}.`;
  const [whole, fraction] = buffer.split(".");
  if (fraction !== undefined) return fraction.length >= 2 ? buffer : buffer + key;
  if (whole === "0") return key;
  return whole.length >= MAX_WHOLE_DIGITS ? buffer : buffer + key;
}

/** Lo escrito, listo para mostrarse: enteros con coma de miles y siempre dos centavos. */
export function displayAmount(buffer: string): { whole: string; fraction: string } {
  const [whole = "", fraction = ""] = buffer.split(".");
  return {
    whole: Number(whole || "0").toLocaleString("en-US"),
    fraction: fraction.padEnd(2, "0"),
  };
}

/** Tecla del teclado propio que corresponde a una tecla física, si la hay. */
export function amountKeyFromKeyboard(key: string): AmountKey | null {
  if (/^\d$/.test(key)) return key as AmountKey;
  if (key === "." || key === ",") return ".";
  if (key === "Backspace") return "del";
  return null;
}
