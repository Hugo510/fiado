/** Cada motivo de la bandeja dicho en palabras del negocio, no del sistema. */
interface ReasonText {
  readonly title: string;
  readonly explanation: string;
}

const REASONS: Record<string, ReasonText> = {
  SECOND_PAYMENT: {
    title: "Pago repetido",
    explanation: "El cobro ya estaba pagado y llegó otro pago. Ninguna nota cambió.",
  },
  AMOUNT_MISMATCH: {
    title: "Monto distinto",
    explanation: "El pago no es por el monto del cobro. La nota sigue pendiente.",
  },
  NO_ACTIVE_CHARGE: {
    title: "Pago sin cobro vigente",
    explanation: "Llegó un pago de un cobro que ya venció, se canceló o no existe.",
  },
  FOREIGN_API_KEY: {
    title: "Aviso de otra cuenta de pey",
    explanation: "El aviso no viene de la llave de pey de este negocio.",
  },
  STORE_MISMATCH: {
    title: "Pago de otro negocio",
    explanation: "El pago trae los datos de un negocio distinto.",
  },
  MALFORMED_EVENT: {
    title: "Aviso que no se pudo leer",
    explanation: "pey envió un aviso con un contenido que Fiado no entiende. No trae monto.",
  },
};

const UNKNOWN: ReasonText = {
  title: "Caso por revisar",
  explanation: "Llegó algo de pey que no saldó ninguna nota.",
};

export function reasonText(reason: string): ReasonText {
  return REASONS[reason] ?? UNKNOWN;
}
