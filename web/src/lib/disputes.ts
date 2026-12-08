/** Notas en duda: las palabras de cada motivo y de cada cierre. Sin estado ni red. */

import type { DisputeReason, DisputeResolution } from "./types";

/** Los motivos en el orden en que se ofrecen al cliente. */
export const DISPUTE_REASONS: readonly DisputeReason[] = ["NOT_ME", "WRONG_AMOUNT", "ALREADY_PAID"];

const OWN_WORDS: Record<DisputeReason, string> = {
  NOT_ME: "No fui yo",
  WRONG_AMOUNT: "El monto no es",
  ALREADY_PAID: "Ya la pagué",
};

const STORE_WORDS: Record<DisputeReason, string> = {
  NOT_ME: "Dice que no fue",
  WRONG_AMOUNT: "Dice que el monto no es",
  ALREADY_PAID: "Dice que ya la pagó",
};

/** El motivo como lo dice el cliente (voz `own`) o como lo lee la tienda. */
export function disputeReasonLabel(reason: string | null, voice: "own" | "store" = "own"): string {
  const words = voice === "own" ? OWN_WORDS : STORE_WORDS;
  if (reason && Object.hasOwn(words, reason)) return words[reason as DisputeReason];
  return voice === "own" ? "No la reconozco" : "No la reconoce";
}

/** Lo que ve el cliente cuando la tienda revisó su duda y la nota sigue abierta. */
export function disputeOutcomeLabel(resolution: DisputeResolution | string | null): string | null {
  return resolution === "KEPT" ? "La tienda la revisó: se mantiene" : null;
}

/** Cómo quedó cerrada una nota en el historial de la tienda. */
export function closedDebtLabel(debt: {
  status: string;
  forgiveReason: string | null;
  paidCents: number;
  paidText: string;
}): string {
  if (debt.status === "PAID") return "Pagado";
  if (debt.status === "CANCELLED") return "Cancelado";
  if (debt.forgiveReason === "SETTLED_OUTSIDE") {
    return debt.paidCents > 0
      ? `Pagó ${debt.paidText} con CoDi, el resto por fuera`
      : "Se pagó por fuera";
  }
  return debt.paidCents > 0 ? `Pagó ${debt.paidText}, se perdonó el resto` : "Perdonado";
}

/** El aviso de mostrador de una nota puesta en duda. */
export function disputeNoticeText(customerName: string, amountText: string): string {
  return `${customerName || "Un cliente"} no reconoce una nota de ${amountText}`;
}
