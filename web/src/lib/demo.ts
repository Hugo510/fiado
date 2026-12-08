"use client";

import { useSyncExternalStore } from "react";
import { EMPTY_TOUR, TOUR_KEY, parseTour, withStep, type TourState, type TourStepId } from "./tour";

/**
 * La tienda de demostración, del lado de la web.
 *
 * La web nunca adivina si lo es: lo dice el servidor (en `/api/me`, en Mi
 * cuenta, en cada comprobante y en `/health`). Aquí solo se recuerda, para la
 * franja fija, y se guarda el avance del recorrido en este navegador.
 */

const listeners = new Set<() => void>();
let demoStore = false;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** Lo llama quien recibe del servidor que esta es la tienda de demostración. */
export function markDemoStore(isDemo: boolean | undefined): void {
  if (!isDemo || demoStore) return;
  demoStore = true;
  notify();
}

export function useDemoStore(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => demoStore,
    () => false,
  );
}

// --- Recorrido ------------------------------------------------------------------------

let cachedRaw: string | null | undefined;
let cachedTour: TourState = EMPTY_TOUR;

function readTour(): TourState {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(TOUR_KEY);
  } catch {
    // Sin almacenamiento: el recorrido dura lo que dure la pestaña.
    return cachedTour;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedTour = parseTour(raw);
  }
  return cachedTour;
}

function writeTour(next: TourState): void {
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedTour = next;
  try {
    window.localStorage.setItem(TOUR_KEY, raw);
  } catch {
    // Se queda en memoria.
  }
  notify();
}

export function useTour(): TourState {
  return useSyncExternalStore(subscribe, readTour, () => EMPTY_TOUR);
}

/** Un paso del recorrido se cumplió. Fuera de la demostración no hace nada. */
export function completeTourStep(id: TourStepId): void {
  if (!demoStore) return;
  const current = readTour();
  const next = withStep(current, id);
  if (next !== current) writeTour(next);
}

export function setTourStep(id: TourStepId, done: boolean): void {
  const current = readTour();
  const next = withStep(current, id, done);
  if (next !== current) writeTour(next);
}

export function setTourHidden(hidden: boolean): void {
  writeTour({ ...readTour(), hidden });
}

export function restartTour(): void {
  writeTour(EMPTY_TOUR);
}
