"use client";

import { useSyncExternalStore } from "react";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { bocinaUnlocked, spanishVoiceAvailable, subscribeVoice } from "@/features/mostrador/voz";
import { fiadoVoiceAvailable } from "@/features/mostrador/vozFiado";
import { useBocinaMode, useBocinaVoice, type BocinaMode } from "@/lib/preferences";

export const BOCINA_ON = "Bocina encendida: cada pago suena aquí";
export const BOCINA_PAUSED = "Bocina en pausa: revisa la lista";

export interface BocinaState {
  readonly mode: BocinaMode;
  /** Ya hubo un toque en esta sesión: el navegador deja sonar. */
  readonly unlocked: boolean;
  /** Hay con qué decir el pago: la Voz de Fiado o una voz en español del teléfono. */
  readonly voiceAvailable: boolean;
  /** Los audios de la Voz de Fiado existen: Ajustes deja elegir entre las dos voces. */
  readonly fiadoVoiceAvailable: boolean;
  /** Suena de verdad: no está en silencio, ya se activó y hay conexión con la tienda. */
  readonly active: boolean;
  /** Por qué está en pausa, dicho con palabras; null si está encendida. */
  readonly pausedBecause: string | null;
}

function snapshot(): string {
  return `${bocinaUnlocked() ? 1 : 0}${spanishVoiceAvailable() ? 1 : 0}${fiadoVoiceAvailable() ? 1 : 0}`;
}

/** El estado de la bocina en este dispositivo. */
export function useBocina(): BocinaState {
  const [mode] = useBocinaMode();
  const { connected } = useMostrador();
  const [chosen] = useBocinaVoice();
  const voice = useSyncExternalStore(subscribeVoice, snapshot, () => "000");
  const unlocked = voice[0] === "1";
  const fiado = voice[2] === "1";
  const pausedBecause =
    mode === "silence"
      ? "Está en silencio en este dispositivo."
      : !unlocked
        ? "Falta activarla con un toque."
        : !connected
          ? "No hay conexión con la tienda."
          : null;
  return {
    mode,
    unlocked,
    voiceAvailable: voice[1] === "1" || (fiado && chosen === "fiado"),
    fiadoVoiceAvailable: fiado,
    active: pausedBecause === null,
    pausedBecause,
  };
}
