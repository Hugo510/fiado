/** Cada motivo de la bandeja dicho en palabras del negocio, no del sistema. */
interface ReasonText {
  readonly title: string;
  readonly explanation: string;
}

const REASONS: Record<string, ReasonText> = {
  SECOND_PAYMENT: {
    title: "Pago repetido",
    explanation:
      "El cobro ya estaba pagado y llegó otro pago que no se pudo aplicar a sus notas. Ninguna nota cambió.",
  },
  OVERPAYMENT: {
    title: "Pago de más",
    explanation:
      "Llegó un pago de un cobro que ya no estaba vigente y es más de lo que el cliente debe. Ninguna nota cambió: acuerda con tu cliente qué hacer.",
  },
  AMOUNT_MISMATCH: {
    title: "Monto distinto",
    explanation: "El pago no es por el monto del cobro. La nota sigue pendiente.",
  },
  NO_ACTIVE_CHARGE: {
    title: "Pago sin cobro vigente",
    explanation: "Llegó un pago de un cobro que no existe o que ya no se pudo aplicar al cliente.",
  },
  FOREIGN_API_KEY: {
    title: "Aviso de otra cuenta de pey",
    explanation: "El aviso no viene de la llave de pey de este negocio.",
  },
  STORE_MISMATCH: {
    title: "Pago de otro negocio",
    explanation: "El pago trae los datos de un negocio distinto.",
  },
  SETTLEMENT_CONFLICT: {
    title: "Pago sin aplicar",
    explanation:
      "El pago llegó justo cuando las notas del cliente estaban cambiando y no se pudo aplicar. El dinero ya está en tu cuenta y ninguna nota cambió. Toca «Reintentar aplicar» para que se abone a su cuenta.",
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
