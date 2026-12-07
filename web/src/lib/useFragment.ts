"use client";

import { useSyncExternalStore } from "react";
import { fragmentValue } from "./links";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/**
 * El valor de una clave del fragmento (#t=…). `null` mientras la página aún no
 * corre en el navegador; cadena vacía si la dirección no lo trae.
 */
export function useFragment(key: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => fragmentValue(window.location.hash, key),
    () => null,
  );
}
