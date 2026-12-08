"use client";

import { useEffect } from "react";
import { apiFetch } from "@/lib/api";
import { markDemoStore, useDemoStore } from "@/lib/demo";

/**
 * Franja fija de la tienda de demostración, en todas las pantallas. Solo
 * aparece si el servidor dice que este despliegue es el de demostración.
 */
export function DemoBand() {
  const demo = useDemoStore();

  // Antes de entrar no hay sesión que lo diga: se le pregunta a la ruta de salud.
  useEffect(() => {
    let active = true;
    apiFetch<{ demo?: boolean }>("/health")
      .then((health) => {
        if (active) markDemoStore(health.demo === true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (demo) document.documentElement.dataset.demo = "";
    else delete document.documentElement.dataset.demo;
  }, [demo]);

  if (!demo) return null;
  return (
    <p
      role="note"
      className="fixed inset-x-0 top-0 z-40 flex h-[calc(var(--alto-franja)+env(safe-area-inset-top))] items-center justify-center bg-tinta px-3 pt-[env(safe-area-inset-top)] text-center text-nota leading-tight font-extrabold text-fondo"
    >
      Tienda de demostración. Los datos son ficticios.
    </p>
  );
}
