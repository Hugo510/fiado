"use client";

import { useOnline } from "@/lib/online";

/** Aviso fijo mientras no hay conexión. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;

  return (
    <div className="offline-banner" role="status" aria-live="polite">
      <strong>Sin conexión.</strong> Puedes ver la pantalla, pero no anotar fiados ni cobrar hasta
      que vuelva el internet.
    </div>
  );
}
