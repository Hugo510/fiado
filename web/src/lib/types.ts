/** Formas de la API de Fiado. Los montos son centavos enteros. */

export type Role = "owner" | "employee";

export interface Me {
  readonly user: { readonly id: string; readonly email: string | null; readonly role: Role };
  readonly store: { readonly id: string; readonly name: string };
}

export interface Customer {
  readonly id: string;
  readonly name: string;
  readonly phoneMasked: string;
  readonly owes: boolean;
  /** Solo para el dueño. */
  readonly phone?: string;
  readonly balanceCents?: number;
  readonly createdAt?: number;
}

export type DebtStatus = "OPEN" | "CHARGING" | "PAID" | "CANCELLED";

export interface Debt {
  readonly id: string;
  readonly customerId: string;
  readonly concept: string;
  readonly amountCents: number;
  readonly status: DebtStatus;
  readonly createdAt: number;
  readonly closedAt: number | null;
  readonly chargeId: string | null;
}

export type Channel = "QR" | "PUSH" | "LINK";
export type ChargeStatus = "PENDING" | "PAID" | "EXPIRED" | "CANCELLED";

export interface Charge {
  readonly id: string;
  readonly customerId: string;
  readonly debtIds: readonly string[];
  readonly amountCents: number;
  readonly channel: Channel;
  readonly status: ChargeStatus;
  readonly createdAt: number;
  readonly validUntil: number;
  readonly paidAt: number | null;
  readonly qrString: string | null;
  readonly linkUrl: string | null;
}

export interface CounterEvent {
  readonly cursor: string;
  readonly type: string;
  readonly customerName: string;
  readonly chargeId: string;
  readonly amountCents: number;
  readonly createdAt: number;
}

export interface SummaryPayment {
  readonly transactionId: string;
  readonly amountCents: number;
  readonly channel: Channel;
  readonly paidAt: number;
  readonly settled: boolean;
  readonly customerName: string | null;
  readonly exceptionReason: string | null;
}

export interface DaySummary {
  readonly date: string;
  readonly isToday: boolean;
  readonly collectedCents: number;
  readonly collectedCount: number;
  readonly notedCents: number;
  readonly notedCount: number;
  readonly exceptionCents: number;
  readonly exceptionCount: number;
  readonly outstandingCents: number;
  readonly owingCustomers: number;
  /** Casos abiertos en la bandeja, de cualquier día. */
  readonly openExceptions: number;
  readonly payments: readonly SummaryPayment[];
}

export type ExceptionReason =
  | "SECOND_PAYMENT"
  | "AMOUNT_MISMATCH"
  | "NO_ACTIVE_CHARGE"
  | "FOREIGN_API_KEY"
  | "STORE_MISMATCH"
  | "MALFORMED_EVENT";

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
  readonly resolvedAt: number | null;
  readonly resolutionNote: string | null;
}

export interface ExceptionTray {
  readonly open: readonly ExceptionCase[];
  readonly resolved: readonly ExceptionCase[];
}
