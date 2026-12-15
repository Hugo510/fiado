import { useEffect } from "react";

/**
 * Pedir «Agregar cliente» desde otra pantalla u hoja: la libreta abre su hoja de
 * cliente nuevo. Viaja por la sesión del navegador para sobrevivir al cambio de
 * pantalla, y con un evento por si la libreta ya está a la vista.
 */
const KEY = "fiado.agregar-cliente";
const EVENT = "fiado:agregar-cliente";

export function requestAddCustomer(): void {
  try {
    window.sessionStorage.setItem(KEY, "1");
  } catch {
    // Sin almacenamiento, el evento basta cuando la libreta ya está a la vista.
  }
  window.dispatchEvent(new Event(EVENT));
}

/** En la libreta: llama a `open(true)` (el que abre su hoja) cuando alguien pidió agregar un cliente. */
export function useAddCustomerRequest(open: (adding: true) => void): void {
  useEffect(() => {
    const check = (event?: Event) => {
      let asked = event !== undefined;
      try {
        asked = window.sessionStorage.getItem(KEY) !== null || asked;
        window.sessionStorage.removeItem(KEY);
      } catch {
        // Sin almacenamiento solo cuenta el evento.
      }
      if (asked) open(true);
    };
    check();
    window.addEventListener(EVENT, check);
    return () => window.removeEventListener(EVENT, check);
  }, [open]);
}
