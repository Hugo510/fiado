"use client";

import { useSyncExternalStore } from "react";

/** Si la tarjeta de primeros pasos de una tienda nueva quedó oculta en este navegador. */
const KEY = "fiado.primeros-pasos.ocultos";
const listeners = new Set<() => void>();
let memory = false;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return memory;
  }
}

export function useFirstStepsHidden(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}

export function setFirstStepsHidden(hidden: boolean): void {
  memory = hidden;
  try {
    if (hidden) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Se queda en memoria.
  }
  listeners.forEach((listener) => listener());
}
