/**
 * Acceso rápido: entiende una línea como "lupita 45 pan" (a quién, cuánto y
 * qué se lleva) para anotar un fiado sin abrir el formulario. No adivina: si
 * falta el monto, no hay nada que proponer.
 */

export interface QuickDebt {
  /** Lo escrito antes del monto: parte del nombre del cliente. */
  readonly name: string;
  /** El monto tal como se escribió, sin el signo de pesos. */
  readonly amountText: string;
  /** Lo escrito después del monto. Puede venir vacío. */
  readonly concept: string;
}

const AMOUNT = /^\$?(\d{1,7}(?:\.\d{1,2})?)$/;

/** Sin acentos ni mayúsculas, para comparar nombres como se escriben de prisa. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

export function parseQuickDebt(input: string): QuickDebt | null {
  const words = input.trim().split(/\s+/).filter(Boolean);
  // El monto es el primer número que aparece después de al menos una palabra.
  const at = words.findIndex((word, index) => index > 0 && AMOUNT.test(word));
  if (at === -1) return null;
  const amountText = AMOUNT.exec(words[at])?.[1] ?? "";
  if (Number(amountText) <= 0) return null;
  const concept = words.slice(at + 1).join(" ");
  return {
    name: words.slice(0, at).join(" "),
    amountText,
    // Mayúscula inicial, como se vería escrito en la libreta.
    concept: concept.charAt(0).toUpperCase() + concept.slice(1),
  };
}
