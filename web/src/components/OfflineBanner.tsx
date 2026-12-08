"use client";

import { useOnline } from "@/lib/online";

/** Aviso fijo mientras no hay conexión. Fiado no guarda nada para enviarlo después. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pt-safe sticky top-(--alto-franja) z-40 animate-fade border-b-(length:--borde-ancho) border-amarillo bg-amarillo-tenue px-5 pb-2 text-nota text-tinta"
    >
      <p>
        <strong>Sin conexión.</strong> Puedes ver la pantalla, pero no anotar fiados ni cobrar hasta
        que vuelva el internet.
      </p>
    </div>
  );
}
