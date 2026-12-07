/** Pagar desde su celular: reglas de pantalla. El servidor las vuelve a aplicar. */

export type PayChannel = "PUSH" | "QR";
export type PayAmount = { readonly all: true } | { readonly all: false; readonly cents: number | null };

/** Los primeros dos minutos se pregunta seguido; después, más espaciado. */
export const FAST_POLL_MS = 3_000;
export const SLOW_POLL_MS = 10_000;
export const FAST_POLL_SECONDS = 120;
/** Margen del servidor tras la vigencia, por un pago autorizado justo antes de vencer. */
export const GRACE_SECONDS = 120;

/**
 * Cada cuánto se consulta un cobro en espera, o `null` si ya no tiene caso:
 * pasó su vigencia y su margen, y el servidor ya lo dio por vencido.
 */
export function pollDelayMs(createdAt: number, validUntil: number, now: number): number | null {
  if (now > validUntil + GRACE_SECONDS) return null;
  return now - createdAt < FAST_POLL_SECONDS ? FAST_POLL_MS : SLOW_POLL_MS;
}

/** Los centavos que se van a pagar, o `null` si la cantidad todavía no sirve. */
export function payableCents(
  amount: PayAmount,
  availableCents: number,
  minPartialCents: number,
): number | null {
  if (availableCents <= 0) return null;
  if (amount.all) return availableCents;
  const cents = amount.cents;
  if (cents === null || cents > availableCents) return null;
  // Pagar todo lo disponible no tiene mínimo.
  if (cents < availableCents && cents < minPartialCents) return null;
  return cents;
}

/** El cuerpo de POST /public/charges. Pagar todo viaja como `all`, sin monto. */
export function chargeRequest(
  amount: PayAmount,
  availableCents: number,
  channel: PayChannel,
): { channel: PayChannel; all: true } | { channel: PayChannel; amountCents: number } {
  if (amount.all || amount.cents === availableCents) return { channel, all: true };
  return { channel, amountCents: amount.cents ?? 0 };
}
