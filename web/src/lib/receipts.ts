import type { Channel, Origin, Receipt } from "./types";

/**
 * Quién lee el comprobante: la tienda habla del cliente («su celular»), el
 * cliente se lee a sí mismo («tu celular») y la comprobación pública no supone
 * quién la abre.
 */
export type ReceiptVoice = "tienda" | "cliente" | "publico";

/** De dónde salió el cobro, dicho como lo diría el tendero. */
export const ORIGIN_LABEL: Record<Origin, string> = {
  COUNTER: "en el mostrador",
  CUSTOMER: "desde su celular",
  PAYDAY: "en su día de pago",
};

const ORIGIN_BY_VOICE: Record<ReceiptVoice, Record<Origin, string>> = {
  tienda: ORIGIN_LABEL,
  cliente: {
    COUNTER: "en el mostrador",
    CUSTOMER: "desde tu celular",
    PAYDAY: "en tu día de pago",
  },
  publico: {
    COUNTER: "en el mostrador",
    CUSTOMER: "desde el celular del cliente",
    PAYDAY: "en el día de pago",
  },
};

export const CHANNEL_LABEL: Record<Channel, string> = {
  QR: "Código CoDi",
  PUSH: "Solicitud CoDi a su celular",
  LINK: "Link de pago",
};

const PUSH_BY_VOICE: Record<ReceiptVoice, string> = {
  tienda: CHANNEL_LABEL.PUSH,
  cliente: "Solicitud CoDi a tu celular",
  publico: "Solicitud CoDi al celular",
};

/** «Solicitud CoDi a tu celular, en tu día de pago»: la forma de pago según quién la lee. */
export function paymentMethodLabel(
  channel: Channel,
  origin: Origin | null | undefined,
  voice: ReceiptVoice,
  demo = false,
): string {
  // Un pago simulado no pasó por CoDi: su forma de pago no lo nombra.
  const how = demo
    ? "Pago simulado"
    : channel === "PUSH"
      ? PUSH_BY_VOICE[voice]
      : CHANNEL_LABEL[channel];
  return origin ? `${how}, ${ORIGIN_BY_VOICE[voice][origin]}` : how;
}

/** «Abono» si el cliente siguió debiendo de lo que se le podía cobrar; si no, «Pago». */
export function receiptTitle(receipt: Pick<Receipt, "kind">): string {
  return receipt.kind === "PARTIAL" ? "Abono" : "Pago";
}

/** Lo que alguien teclea como folio, con el formato F-XXXX-XXXX mientras escribe. */
export function formatFolioInput(input: string): string {
  let raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.startsWith("F") && raw.length > 1) raw = raw.slice(1);
  else if (raw === "F") return "F-";
  raw = raw.slice(0, 8);
  if (raw.length === 0) return "";
  return raw.length <= 4 ? `F-${raw}` : `F-${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** El folio está completo: F, cuatro caracteres, cuatro caracteres. */
export function isCompleteFolio(folio: string): boolean {
  return /^F-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(folio);
}
