/** «Fiado en la calle»: palabras y proporciones del tablero. Sin estado ni red. */

import type { AgeBucketKey } from "./types";

const DAY_SECONDS = 24 * 60 * 60;

export const AGE_LABEL: Record<AgeBucketKey, string> = {
  UP_TO_7: "Hasta 7 días",
  FROM_8_TO_15: "De 8 a 15 días",
  FROM_16_TO_30: "De 16 a 30 días",
  OVER_30: "Más de 30 días",
};

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** La edad de la nota más vieja de un cliente. */
export function ageLabel(days: number): string {
  if (days <= 0) return "de hoy";
  return days === 1 ? "desde ayer" : `${days} días`;
}

/** Hace cuánto pagó por última vez. `now` y `lastPaidAt`, en segundos. */
export function lastPaidLabel(lastPaidAt: number | null | undefined, now: number): string {
  if (lastPaidAt == null) return "sin pagos";
  const days = Math.floor(Math.max(0, now - lastPaidAt) / DAY_SECONDS);
  if (days === 0) return "pagó hoy";
  if (days === 1) return "pagó ayer";
  if (days < 14) return `pagó hace ${days} días`;
  if (days < 60) return `pagó hace ${Math.floor(days / 7)} semanas`;
  return `pagó hace ${Math.floor(days / 30)} meses`;
}

const WEEKDAY_LETTER = ["Do", "Lu", "Ma", "Mi", "Ju", "Vi", "Sá"];
const WEEKDAY_NAME = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function weekdayIndex(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** La letra del día de la semana de una fecha `AAAA-MM-DD`. */
export function weekdayLetter(isoDate: string): string {
  return WEEKDAY_LETTER[weekdayIndex(isoDate)];
}

export function weekdayName(isoDate: string): string {
  return WEEKDAY_NAME[weekdayIndex(isoDate)];
}

/**
 * Qué parte de `max` es `value`, de 0 a 100, para el largo de una barra.
 * Un valor mayor a cero nunca queda invisible.
 */
export function barPercent(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((value / max) * 100)));
}
