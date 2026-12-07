"use client";

import { WifiOff } from "lucide-react";
import { useOnline } from "@/lib/online";

/** Aviso fijo mientras no hay conexión. Fiado no guarda nada para enviarlo después. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pt-safe sticky top-0 z-40 flex animate-fade items-start gap-2 bg-amber-soft px-4 pb-2 text-sm text-amber-ink"
    >
      <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        <strong>Sin conexión.</strong> Puedes ver la pantalla, pero no anotar fiados ni cobrar hasta
        que vuelva el internet.
      </p>
    </div>
  );
}
