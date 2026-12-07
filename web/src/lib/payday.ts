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
  [1, "L", "lunes"],
  [2, "M", "martes"],
  [3, "X", "miércoles"],
  [4, "J", "jueves"],
  [5, "V", "viernes"],
  [6, "S", "sábado"],
  [7, "D", "domingo"],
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

/** Lo que dice la pastilla de «Hoy cobran». */
export function todayStatusLabel(status: TodayStatus, scheduledHour: number | null): string {
  switch (status) {
    case "SCHEDULED":
      return scheduledHour === null ? "Programado" : `Programado para las ${hourLabel(scheduledHour)}`;
    case "SENT":
      return "Cobro enviado";
    case "PAID":
      return "Pagó";
    case "NOT_PAID":
      return "No pagó";
    case "FAILED":
      return "No se pudo mandar";
    default:
      return "Sin cobro automático";
  }
}
