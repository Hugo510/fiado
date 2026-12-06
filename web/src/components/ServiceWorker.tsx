"use client";

import { useEffect } from "react";

/**
 * Registra el service worker que guarda la interfaz.
 * Solo en producción: en `next dev` estorbaría a la recarga en caliente.
 */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const version = encodeURIComponent(process.env.NEXT_PUBLIC_BUILD_ID ?? "dev");
    navigator.serviceWorker
      .register(`/sw.js?v=${version}`, { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // Sin service worker la aplicación funciona igual, solo que no abre sin conexión.
      });
  }, []);

  return null;
}
