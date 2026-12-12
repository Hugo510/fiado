/** Día de pago: cómo se dice y cómo viaja. El servidor vuelve a validar todo. */

export type Frequency = "WEEKLY" | "BIWEEKLY" | "MONTHLY";
/** Día de la semana (1 lunes a 7 domingo), del mes (1 a 28) o `"LAST"`: el último del mes. */
export type PaydayDay = number | "LAST" | null;

export interface PaydayChoice {
  readonly frequency: Frequency;
  readonly day: PaydayDay;
}

export type TodayStatus = "NO_AUTO" | "SCHEDULED" | "SENT" | "PAID" | "NOT_PAID" | "FAILED";

export const WEEKDAYS: ReadonlyArray<readonly [number, string, string]> = [
  [1, "Lu", "lunes"],
  [2, "Ma", "martes"],
  [3, "Mi", "miércoles"],
  [4, "Ju", "jueves"],
  [5, "Vi", "viernes"],
  [6, "Sá", "sábado"],
  [7, "Do", "domingo"],
];

/** Horas en que puede salir el cobro automático: fuera del horario de silencio. */
export const PAYDAY_HOURS: readonly number[] = Array.from({ length: 13 }, (_, index) => index + 8);

/** "cada viernes", "cada quincena", "el día 5 de cada mes", "el último día de cada mes". */
export function paydayLabel(choice: PaydayChoice): string {
  if (choice.frequency === "WEEKLY") {
    const weekday = WEEKDAYS.find(([number]) => number === choice.day);
    return weekday ? `cada ${weekday[2]}` : "cada semana";
  }
  if (choice.frequency === "BIWEEKLY") return "cada quincena";
  return choice.day === "LAST" || choice.day === null
    ? "el último día de cada mes"
    : `el día ${choice.day} de cada mes`;
}

/** Si la elección ya se puede guardar: la semana y el mes necesitan su día. */
export function paydayReady(choice: PaydayChoice): boolean {
  if (choice.frequency === "BIWEEKLY") return true;
  if (choice.frequency === "WEEKLY") {
    return typeof choice.day === "number" && choice.day >= 1 && choice.day <= 7;
  }
  return choice.day === "LAST" || (typeof choice.day === "number" && choice.day >= 1 && choice.day <= 28);
}

/** El cuerpo de PUT …/payday. La quincena viaja sin día. */
export function paydayRequest(
  choice: PaydayChoice,
  autoPush: boolean,
): { frequency: Frequency; day?: number | "LAST"; autoPush: boolean } {
  if (choice.frequency === "BIWEEKLY" || choice.day === null) {
    return { frequency: choice.frequency, autoPush };
  }
  return { frequency: choice.frequency, day: choice.day, autoPush };
}

/** "10:00", "18:00": la hora del negocio, sin minutos. */
export function hourLabel(hour: number): string {
  return `${hour}:00`;
}

/** "viernes 11 de diciembre" a partir de `AAAA-MM-DD`, sin depender de la zona del equipo. */
export function dueDateLabel(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("es-MX", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** Lo que hace falta de una fila de «Hoy cobran» para decir su estado. */
export interface TodayState {
  readonly status: TodayStatus;
  readonly scheduledHour: number | null;
  readonly attempts: number;
  readonly sentAt: number | null;
  readonly paidAt: number | null;
}

/** "10:14": la hora en 24 horas, como la dice el negocio en «Hoy cobran». */
function clock24(seconds: number): string {
  const date = new Date(seconds * 1000);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Lo que dice la pastilla de «Hoy cobran»: el intento y su hora. */
export function todayStatusLabel(entry: TodayState): string {
  switch (entry.status) {
    case "SCHEDULED":
      return entry.scheduledHour === null
        ? "Programado"
        : `Programado para las ${hourLabel(entry.scheduledHour)}`;
    case "SENT": {
      const which = entry.attempts >= 2 ? "Segundo cobro enviado" : "Cobro enviado";
      return entry.sentAt === null ? which : `${which} · ${clock24(entry.sentAt)}`;
    }
    case "PAID":
      return entry.paidAt === null ? "Pagó" : `Pagó a las ${clock24(entry.paidAt)}`;
    case "NOT_PAID":
      return "No pagó";
    case "FAILED":
      return "No se pudo mandar";
    default:
      return "Sin cobro automático";
  }
}
