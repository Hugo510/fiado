import type { Customer, Me } from "./types";

/** El límite de crédito de un cliente, como lo ve la tienda. */
export interface Credit {
  readonly limitCents: number;
  /** Cuánto más se le puede fiar. */
  readonly availableCents: number;
  /** Va arriba del 80 % de su límite. */
  readonly near: boolean;
}

/** Los límites se aplican salvo que el dueño los apague en Ajustes. */
export function creditLimitsOn(me: Me | null): boolean {
  return me?.store.creditLimitsEnabled ?? true;
}

/** El límite del cliente, o `null` si no tiene o si los límites están apagados. */
export function creditOf(
  customer: Pick<Customer, "creditLimitCents" | "creditAvailableCents" | "nearCreditLimit" | "balanceCents">,
  enabled: boolean,
): Credit | null {
  const limit = customer.creditLimitCents;
  if (!enabled || limit === null || limit === undefined) return null;
  return {
    limitCents: limit,
    availableCents: customer.creditAvailableCents ?? Math.max(0, limit - customer.balanceCents),
    near: customer.nearCreditLimit ?? customer.balanceCents * 100 > limit * 80,
  };
}

/** Lo que dice la pastilla de la libreta y de la cuenta. */
export function creditPillText(credit: Credit): string {
  return credit.availableCents === 0 ? "En su límite" : "Cerca del límite";
}
