"use client";

import { Volume2 } from "lucide-react";
import { BotonSecundario, TRAZO } from "@/components/ui/botones";
import { playPaidChime } from "@/features/mostrador/chime";
import { unlockBocina } from "@/features/mostrador/voz";
import { useBocina } from "./useBocina";

/**
 * Los navegadores exigen un toque antes de dejar sonar. Mientras no lo haya en
 * esta sesión, y la bocina no esté en silencio, este botón lo pide.
 */
export function ActivarBocina({ className }: { className?: string }) {
  const { mode, unlocked } = useBocina();
  if (mode === "silence" || unlocked) return null;
  return (
    <BotonSecundario
      className={className}
      icon={<Volume2 className="size-5" strokeWidth={TRAZO} aria-hidden />}
      onClick={() => {
        unlockBocina();
        // La campanita confirma que este teléfono sí suena.
        playPaidChime();
      }}
    >
      Activar la bocina
    </BotonSecundario>
  );
}
