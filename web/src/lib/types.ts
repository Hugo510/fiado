/** Formas de la API de Fiado. Los montos son centavos enteros. */

import type { Frequency, PaydayDay, TodayStatus } from "./payday";

export type Role = "owner" | "employee";

export interface Me {
  readonly user: { readonly id: string; readonly email: string | null; readonly role: Role };
  readonly store: {
    readonly id: string;
    readonly name: string;
    /** Abono mínimo. Cobrar todo lo disponible no tiene mínimo. */
    readonly minPartialCents: number;
    /** Si al cobrar se ofrece «Crear un link de pago». Lo enciende el dueño. */
    readonly paymentLinkEnabled: boolean;
    /** Si los límites de crédito se aplican y se muestran. Lo apaga el dueño en Ajustes. */
    readonly creditLimitsEnabled?: boolean;
    /** Este despliegue es la tienda de demostración. Lo dice el servidor. */
    readonly demo?: boolean;
    /** Solo en una tienda dada de alta con su propia CLABE: su cuenta para cobrar. */
    readonly bankAccount?: StoreBankAccount | null;
  };
}

/** La cuenta para cobrar de una tienda dada de alta. Nunca trae la CLABE completa. */
export interface StoreBankAccount {
  readonly clabeLast4: string;
  readonly status: "PENDING" | "PROCESSING" | "ACTIVE" | "ERROR";
  /** Solo con la cuenta activa se puede cobrar; fiar se puede siempre. */
  readonly canCollect: boolean;
  readonly registeredAt: number;
  readonly checkedAt: number;
  readonly activatedAt: number | null;
  /** Qué falta para que se active, o `null` si ya no está en trámite. */
  readonly notice: string | null;
}

export interface Customer {
  readonly id: string;
  readonly name: string;
  readonly phoneMasked: string;
  /** Cliente de ejemplo de la siembra (celular ficticio): no se le manda el cobro al celular. */
  readonly examplePhone?: boolean;
  readonly owes: boolean;
  /** Lo que falta de sus notas. */
  readonly balanceCents: number;
  /** Lo que ya apartaron sus cobros en curso. */
  readonly reservedCents: number;
  /** Lo que se le puede cobrar ahora: saldo menos lo apartado. */
  readonly availableCents: number;
  /** Lo que suman sus notas en duda: no entra en ningún cobro mientras la tienda las revisa. */
  readonly disputedCents: number;
  readonly disputedCount: number;
  readonly payday: Payday | null;
  /** Hasta cuánto se le fía. Sin valor, no tiene límite. */
  readonly creditLimitCents?: number | null;
  /** Cuánto más se le puede fiar. */
  readonly creditAvailableCents?: number | null;
  /** Su saldo va arriba del 80 % de su límite. */
  readonly nearCreditLimit?: boolean;
  /** Solo para el dueño. */
  readonly phone?: string;
  readonly createdAt?: number;
  /** Cuándo se anotó su nota abierta más vieja. Solo para el dueño. */
  readonly oldestOpenDebtAt?: number | null;
  readonly lastPaidAt?: number | null;
}

/** El día de pago de un cliente y su cobro automático. */
export interface Payday {
  readonly frequency: Frequency;
  readonly day: PaydayDay;
  /** `AAAA-MM-DD`, en la zona del negocio. */
  readonly nextDueDate: string | null;
  readonly autoPush: boolean;
  /** Cuándo se autorizó el cobro automático. */
  readonly autoPushConsentAt: number | null;
}

/** Un cliente en «Hoy cobran». */
export interface TodayEntry {
  readonly customer: Customer;
  readonly status: TodayStatus;
  /** Hora del siguiente intento automático, si queda alguno. */
  readonly scheduledHour: number | null;
  /** Su cobro de día de pago en curso. */
  readonly charge: Charge | null;
  /** Solicitudes automáticas que ya salieron hoy: la segunda es el «segundo cobro». */
  readonly attempts: number;
  /** Cuándo salió su último cobro de hoy, automático o mandado a mano. */
  readonly sentAt: number | null;
  /** Cuándo pagó hoy. */
  readonly paidAt: number | null;
}

export interface TodayList {
  readonly date: string;
  readonly entries: readonly TodayEntry[];
}

export type DebtStatus = "OPEN" | "PAID" | "CANCELLED" | "FORGIVEN";

/** Por qué el cliente no reconoce una nota. */
export type DisputeReason = "NOT_ME" | "WRONG_AMOUNT" | "ALREADY_PAID";
/** Cómo cerró la tienda una duda. `KEPT` es «sí es suya»: la nota sigue abierta. */
export type DisputeResolution = "KEPT" | "CANCELLED" | "FORGIVEN" | "SETTLED_OUTSIDE";

/** La duda de una nota, como la ve la tienda. */
export interface DebtDispute {
  /** Sigue en duda: la tienda aún no la resuelve. */
  readonly open: boolean;
  readonly at: number;
  readonly reason: DisputeReason | null;
  /** Lo que la duda saca de lo cobrable. */
  readonly cents: number;
  readonly resolvedAt: number | null;
  readonly resolution: DisputeResolution | null;
  readonly resolvedBy: string | null;
}

/** Una nota en duda con su cliente, en «Notas en duda». */
export interface DisputeEntry {
  readonly customer: Customer;
  readonly debt: Debt;
}

export interface DisputeList {
  readonly count: number;
  readonly totalCents: number;
  readonly disputes: readonly DisputeEntry[];
}

export interface Debt {
  readonly id: string;
  readonly customerId: string;
  readonly concept: string;
  readonly amountCents: number;
  /** Lo que ya confirmó el banco para esta nota. */
  readonly paidCents: number;
  /** Lo que tienen apartado los cobros en curso. «En cobro» es `reservedCents > 0`. */
  readonly reservedCents: number;
  readonly forgivenCents: number;
  /** Lo que falta por pagar. */
  readonly remainingCents: number;
  /** Lo que todavía puede entrar en un cobro nuevo. */
  readonly availableCents: number;
  readonly status: DebtStatus;
  /** Con `FORGIVEN`: se perdonó (`FORGIVEN`) o se pagó por fuera (`SETTLED_OUTSIDE`). */
  readonly forgiveReason: "FORGIVEN" | "SETTLED_OUTSIDE" | null;
  readonly createdAt: number;
  readonly closedAt: number | null;
  /** `null` si el cliente nunca la puso en duda. */
  readonly dispute: DebtDispute | null;
}

export interface Allocation {
  readonly debtId: string;
  readonly cents: number;
}

export type Channel = "QR" | "PUSH" | "LINK";
export type ChargeStatus = "PENDING" | "PAID" | "EXPIRED" | "CANCELLED";

export interface Charge {
  readonly id: string;
  readonly customerId: string;
  readonly debtIds: readonly string[];
  /** Cuánto aparta el cobro de cada nota. */
  readonly allocations: readonly Allocation[];
  readonly amountCents: number;
  readonly origin: "COUNTER" | "CUSTOMER" | "PAYDAY";
  /** `FULL` cubre todo lo disponible del cliente; `PARTIAL` es un abono. */
  readonly kind: "FULL" | "PARTIAL";
  /** Hacían falta más de 20 notas: cubre solo las 20 más viejas. */
  readonly truncated: boolean;
  readonly channel: Channel;
  readonly status: ChargeStatus;
  readonly createdAt: number;
  readonly validUntil: number;
  readonly paidAt: number | null;
  /** El comprobante del pago que lo saldó. */
  readonly receiptId: string | null;
  readonly qrString: string | null;
  readonly linkUrl: string | null;
}

export type Origin = "COUNTER" | "CUSTOMER" | "PAYDAY";

export interface CounterEvent {
  readonly cursor: string;
  /**
   * `CHARGE_PAID`, `LATE_PAYMENT_APPLIED` si el pago no saldó su cobro,
   * `DEBT_DISPUTED` si un cliente puso una nota en duda (no es un pago) o
   * `PAYMENT_HELD` si un pago quedó en «Por revisar» (no se aplicó).
   */
  readonly type: string;
  readonly customerName: string;
  readonly chargeId: string;
  readonly amountCents: number;
  readonly createdAt: number;
  readonly receiptId: string | null;
  readonly origin: Origin | null;
  readonly customerId: string | null;
  readonly debtId: string | null;
  /** Fue un abono: el cliente sigue debiendo. */
  readonly partial?: boolean;
  /** Pago simulado de la tienda de demostración. */
  readonly demo?: boolean;
}

/** `now` es la hora del servidor: contra ella se mide la edad de cada aviso. */
export interface CounterNews {
  readonly events: CounterEvent[];
  readonly cursor: string;
  readonly now?: number;
}

export interface ReceiptLine {
  readonly debtId: string;
  readonly concept: string;
  readonly cents: number;
}

/** Comprobante de un pago confirmado por pey, como lo ve la tienda. */
export interface Receipt {
  readonly id: string;
  readonly folio: string;
  readonly storeName: string;
  readonly customerId: string;
  readonly customerFirstName: string;
  readonly amountCents: number;
  /** Cuándo se registró el pago. */
  readonly issuedAt: number;
  readonly paidAt: number;
  readonly channel: Channel;
  readonly origin: Origin;
  readonly kind: "FULL" | "PARTIAL";
  readonly appliedAs: "CHARGE" | "LATE" | "ADDITIONAL";
  /** Recibido fuera de tiempo: después de la vigencia de su cobro. */
  readonly late: boolean;
  readonly lines: readonly ReceiptLine[];
  readonly balanceAfterCents: number;
  readonly chargeId: string;
  readonly trackingKey: string | null;
  /** Pago simulado de la tienda de demostración: no se movió dinero. */
  readonly demo?: boolean;
  /** Token de su enlace público. Solo llega al pedir un comprobante, no en listas. */
  readonly shareToken?: string | null;
}

/** El enlace de Mi cuenta de un cliente, para compartirlo desde la tienda. */
export interface AccountLink {
  readonly token: string;
  /** Ruta dentro del sitio; la dirección completa la arma quien la comparte. */
  readonly path: string;
  readonly enabled: boolean;
  /** Mi cuenta encendida para todo el negocio (Ajustes). */
  readonly publicAccountEnabled: boolean;
}

export interface StoreSettings {
  readonly storeName: string;
  readonly timezone: string;
  readonly publicAccountEnabled: boolean;
  readonly minPartialCents: number;
  readonly linkIdleDays: number;
  /** Hora del primer intento automático del día de pago, y del segundo. */
  readonly paydayHour: number;
  readonly paydayRetryHour: number;
  readonly paydayPushValiditySeconds: number;
  /** «Crear un link de pago» al cobrar. Nace apagado. */
  readonly paymentLinkEnabled: boolean;
  /** Límite de crédito por cliente. Apagado, ninguno se aplica ni se muestra. */
  readonly creditLimitsEnabled: boolean;
}

/** Una nota como la ve su cliente en Mi cuenta. */
export interface PublicDebt {
  readonly id: string;
  readonly concept: string;
  readonly createdAt: number;
  readonly amountCents: number;
  readonly remainingCents: number;
  /** Un cobro en curso ya la tiene apartada: no se puede poner en duda. */
  readonly inCharge: boolean;
  readonly dispute: {
    readonly open: boolean;
    readonly reason: DisputeReason | null;
    readonly resolution: DisputeResolution | null;
  } | null;
}

/** Mi cuenta: lo que el cliente ve con su enlace. */
export interface PublicAccount {
  readonly store: { readonly name: string; readonly demo?: boolean };
  readonly customer: {
    readonly firstName: string;
    readonly phoneLast4: string;
    readonly balanceCents: number;
    readonly reservedCents: number;
    readonly availableCents: number;
    readonly disputedCents: number;
    readonly payday: Payday | null;
    readonly creditLimitCents?: number | null;
    readonly creditAvailableCents?: number | null;
  };
  readonly debts: readonly PublicDebt[];
  readonly pendingCharges: readonly {
    readonly id: string;
    readonly amountCents: number;
    readonly channel: Channel;
    readonly kind: "FULL" | "PARTIAL";
    readonly origin: Origin;
    readonly validUntil: number;
  }[];
  /** El cobro en curso que el propio cliente creó, para retomar la espera. */
  readonly ownChargeId: string | null;
  readonly minPartialCents: number;
  readonly receipts: readonly {
    readonly id: string;
    readonly folio: string;
    readonly amountCents: number;
    readonly issuedAt: number;
    readonly kind: "FULL" | "PARTIAL";
    readonly origin: Origin;
    readonly late: boolean;
    readonly demo?: boolean;
  }[];
}

/** El cobro del cliente, como lo ve al pagar desde su celular. */
export interface OwnCharge {
  readonly id: string;
  readonly amountCents: number;
  readonly channel: Channel;
  readonly kind: "FULL" | "PARTIAL";
  readonly origin: Origin;
  readonly truncated: boolean;
  readonly status: "PENDING" | "PAID" | "EXPIRED" | "CANCELLED";
  readonly createdAt: number;
  readonly validUntil: number;
  readonly paidAt: number | null;
  readonly receiptId: string | null;
  readonly qrString: string | null;
  readonly phoneLast4: string;
}

/** Lo que muestra la tarjeta de un comprobante. La comprobación pública no trae notas ni saldo. */
export interface ReceiptCard {
  readonly folio: string;
  readonly storeName: string;
  readonly customerFirstName: string;
  readonly amountCents: number;
  readonly issuedAt: number;
  readonly channel: Channel;
  readonly origin?: Origin;
  readonly late: boolean;
  readonly lines?: readonly { readonly concept: string; readonly cents: number }[];
  readonly balanceAfterCents?: number;
  readonly trackingKey?: string | null;
  /** Pago simulado de la tienda de demostración: nunca se presenta como confirmado por CoDi. */
  readonly demo?: boolean;
}

/** Uno de sus comprobantes, visto por el cliente en Mi cuenta. */
export interface OwnReceipt extends ReceiptCard {
  readonly id: string;
  readonly origin: Origin;
  readonly kind: "FULL" | "PARTIAL";
  readonly shareToken: string;
}

export interface ReceiptPage {
  readonly receipts: readonly Receipt[];
  readonly nextCursor: string | null;
}

export interface SummaryPayment {
  readonly transactionId: string;
  readonly amountCents: number;
  readonly channel: Channel;
  readonly paidAt: number;
  readonly settled: boolean;
  readonly customerName: string | null;
  readonly exceptionReason: string | null;
  readonly receiptId: string | null;
  readonly folio: string | null;
  readonly origin: Origin | null;
  readonly late: boolean;
  /** Pago simulado: no cuenta en lo cobrado. */
  readonly demo?: boolean;
}

export interface DaySummary {
  readonly date: string;
  readonly isToday: boolean;
  readonly collectedCents: number;
  readonly collectedCount: number;
  /** Lo cobrado según de dónde salió el cobro. */
  readonly collectedByOrigin: Readonly<Record<Origin, number>>;
  /** Cuántos de los pagos fueron abonos. */
  readonly partialCount: number;
  readonly notedCents: number;
  readonly notedCount: number;
  readonly exceptionCents: number;
  readonly exceptionCount: number;
  readonly outstandingCents: number;
  readonly owingCustomers: number;
  /** Casos abiertos en la bandeja, de cualquier día. */
  readonly openExceptions: number;
  /** Pagos simulados del día (tienda de demostración). Van aparte de lo cobrado. */
  readonly simulatedCents?: number;
  readonly simulatedCount?: number;
  readonly payments: readonly SummaryPayment[];
}

export type ExceptionReason =
  | "SECOND_PAYMENT"
  | "OVERPAYMENT"
  | "AMOUNT_MISMATCH"
  | "NO_ACTIVE_CHARGE"
  | "FOREIGN_API_KEY"
  | "STORE_MISMATCH"
  | "MALFORMED_EVENT"
  | "SETTLEMENT_CONFLICT";

/** Un caso de la bandeja: algo que llegó de pey y no saldó ninguna nota. */
export interface ExceptionCase {
  readonly id: string;
  readonly reason: ExceptionReason | string;
  readonly detail: string;
  readonly status: "OPEN" | "RESOLVED";
  readonly createdAt: number;
  readonly amountCents: number | null;
  readonly channel: Channel | null;
  readonly transactionId: string | null;
  readonly chargeId: string | null;
  readonly customerName: string | null;
  /** Del cobro al que apuntaba el pago: de quién era y de cuánto. Una API anterior no los manda. */
  readonly customerId?: string | null;
  readonly expectedCents?: number | null;
  readonly resolvedAt: number | null;
  readonly resolutionNote: string | null;
}

export interface ExceptionTray {
  readonly open: readonly ExceptionCase[];
  readonly resolved: readonly ExceptionCase[];
}

export type AgeBucketKey = "UP_TO_7" | "FROM_8_TO_15" | "FROM_16_TO_30" | "OVER_30";

/** «Fiado en la calle»: el tablero del dueño. */
export interface Dashboard {
  /** `AAAA-MM-DD` de hoy, en la zona del negocio. */
  readonly date: string;
  readonly totalCents: number;
  readonly owingCustomers: number;
  /** El saldo según la edad de la nota más vieja de cada cliente. */
  readonly aging: readonly {
    readonly bucket: AgeBucketKey;
    readonly cents: number;
    readonly customers: number;
  }[];
  readonly topDebtors: readonly {
    readonly customer: Customer;
    readonly ageDays: number;
    readonly lastPaidAt: number | null;
  }[];
  /** Los últimos siete días, del más viejo a hoy. */
  readonly week: readonly {
    readonly date: string;
    readonly notedCents: number;
    readonly collectedCents: number;
  }[];
  readonly weekNotedCents: number;
  readonly weekCollectedCents: number;
  readonly collectedByOrigin: Readonly<Record<Origin, number>>;
  /** Por persona de la tienda: solo su etiqueta, nunca su correo. */
  readonly people: readonly {
    readonly label: string;
    readonly notedCount: number;
    readonly notedCents: number;
    readonly chargedCount: number;
    readonly chargedCents: number;
  }[];
  readonly disputes: { readonly count: number; readonly cents: number };
  /** De lo que se cerró en 7 y 30 días: con CoDi y por fuera. */
  readonly closures: readonly {
    readonly days: number;
    readonly codiCents: number;
    readonly outsideCents: number;
    readonly outsideCount: number;
    /** `null` si no se cerró nada en el periodo. */
    readonly codiPercent: number | null;
    readonly outsidePercent: number | null;
  }[];
}
