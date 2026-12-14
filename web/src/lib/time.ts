/** Fechas para mostrar. La API entrega segundos desde 1970. */

const TIME = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
const LONG_DAY = new Intl.DateTimeFormat("es-MX", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "hoy, 3:40 p.m.", "ayer", "3 dic". */
export function relativeDay(seconds: number, now: Date = new Date()): string {
  const date = new Date(seconds * 1000);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return `hoy, ${TIME.format(date)}`;
  if (days === 1) return "ayer";
  if (days < 7) return `hace ${days} días`;
  return DAY.format(date);
}

const DAY_TIME = new Intl.DateTimeFormat("es-MX", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const DAY_MONTH = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long" });

/** "7 dic 2026, 1:42 p.m.": fecha completa de un comprobante. */
export function dayAndTime(seconds: number): string {
  return DAY_TIME.format(new Date(seconds * 1000));
}

/** "1 de diciembre". */
export function dayOfMonth(seconds: number): string {
  return DAY_MONTH.format(new Date(seconds * 1000));
}

export function clockTime(seconds: number): string {
  return TIME.format(new Date(seconds * 1000));
}

/** "AAAA-MM-DD" de una fecha local, como lo espera GET /api/summary. */
export function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function shiftIsoDay(day: string, delta: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return isoDay(new Date(year, month - 1, date + delta));
}

export function longDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return LONG_DAY.format(new Date(year, month - 1, date));
}

/** "9:41" a partir de segundos restantes. */
export function countdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

let clockOffset = 0;

/**
 * Guarda la diferencia entre la hora del servidor y la del dispositivo, en
 * segundos. La vigencia de un cobro la decide el servidor: con el reloj del
 * teléfono adelantado, la cuenta regresiva diría «venciendo» desde el inicio.
 */
export function syncClock(serverTime: number | undefined, localMs: number = Date.now()): void {
  if (typeof serverTime === "number" && Number.isFinite(serverTime)) {
    clockOffset = serverTime - Math.floor(localMs / 1000);
  }
}

/** La hora actual según el servidor, en segundos. Sin sincronizar, la del dispositivo. */
export function serverNow(localMs: number = Date.now()): number {
  return Math.floor(localMs / 1000) + clockOffset;
}
