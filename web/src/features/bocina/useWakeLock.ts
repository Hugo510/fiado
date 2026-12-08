"use client";

import { useEffect, useState } from "react";

export type WakeLockStatus = "unsupported" | "pending" | "held" | "released";

/**
 * Mantiene la pantalla encendida mientras la pantalla que lo usa está abierta,
 * con `navigator.wakeLock` del navegador. El sistema suelta el permiso al
 * ocultar la pestaña o por ahorro de batería: se vuelve a pedir al regresar.
 * Si el navegador no lo tiene o lo niega, la pantalla lo dice y sigue funcionando.
 */
export function useWakeLock(): WakeLockStatus {
  const [status, setStatus] = useState<WakeLockStatus>("pending");

  useEffect(() => {
    if (!("wakeLock" in navigator)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- depende del navegador, no del servidor
      setStatus("unsupported");
      return;
    }
    let sentinel: WakeLockSentinel | null = null;
    let closed = false;

    const request = async () => {
      if (closed || document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (closed) {
          void next.release();
          return;
        }
        sentinel = next;
        next.addEventListener("release", () => {
          if (!closed) setStatus("released");
        });
        setStatus("held");
      } catch {
        // Batería baja, ahorro de energía o permiso negado.
        if (!closed) setStatus("released");
      }
    };
    const onVisible = () => void request();

    void request();
    document.addEventListener("visibilitychange", onVisible);
    // Si el primer intento se negó por falta de un toque, el siguiente toque lo logra.
    document.addEventListener("pointerdown", onVisible);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", onVisible);
      void sentinel?.release().catch(() => undefined);
    };
  }, []);

  return status;
}
