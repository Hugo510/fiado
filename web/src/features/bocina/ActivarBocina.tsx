"use client";

import { Volume2, VolumeOff } from "lucide-react";
import { BotonCuadrado, BotonSecundario, TRAZO } from "@/components/ui/botones";
import { useToast } from "@/components/ui/Toasts";
import { playPaidChime } from "@/features/mostrador/chime";
import { unlockBocina } from "@/features/mostrador/voz";
import { BOCINA_ON, useBocina } from "./useBocina";

/**
 * Los navegadores exigen un toque antes de dejar sonar. Mientras no lo haya en
 * esta sesión, y la bocina no esté en silencio, este botón lo pide.
 */
export function ActivarBocina({
  className,
  compacto = false,
}: {
  className?: string;
  /** En la cabecera de las pestañas: un botón cuadrado que no le quita alto a la lista. */
  compacto?: boolean;
}) {
  const { mode, unlocked } = useBocina();
  const toast = useToast();
  if (mode === "silence" || unlocked) return null;
  const activar = () => {
    unlockBocina();
    // La campanita confirma que este teléfono sí suena.
    playPaidChime();
  };
  if (compacto) {
    return (
      <BotonCuadrado
        label="Activar la bocina"
        className={className}
        onClick={() => {
          activar();
          // El botón desaparece al tocarlo: el estado se dice con palabras.
          toast(BOCINA_ON);
        }}
      >
        <VolumeOff className="size-5" strokeWidth={TRAZO} aria-hidden />
      </BotonCuadrado>
    );
  }
  return (
    <BotonSecundario
      className={className}
      icon={<Volume2 className="size-5" strokeWidth={TRAZO} aria-hidden />}
      onClick={activar}
    >
      Activar la bocina
    </BotonSecundario>
  );
}
