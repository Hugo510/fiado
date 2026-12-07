/** Reglas de un abono en pantalla. El servidor las vuelve a aplicar: aquí solo se avisa antes. */

/** Abono mínimo si el servidor todavía no dijo el suyo. */
export const DEFAULT_MIN_PARTIAL_CENTS = 1000;

export type PartialAmountProblem = "EMPTY" | "ABOVE_AVAILABLE" | "BELOW_MINIMUM";

/** Por qué no se puede cobrar esa cantidad, o `null` si sí se puede. */
export function partialAmountProblem(
  cents: number | null,
  availableCents: number,
  minPartialCents: number,
): PartialAmountProblem | null {
  if (cents === null) return "EMPTY";
  if (cents > availableCents) return "ABOVE_AVAILABLE";
  // Pagar todo lo disponible no tiene mínimo.
  if (cents < availableCents && cents < minPartialCents) return "BELOW_MINIMUM";
  return null;
}
