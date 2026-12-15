"use client";

import { useSyncExternalStore } from "react";

/** Preferencias del dispositivo. Viven en localStorage: no son datos del negocio. */

const SOUND_KEY = "fiado.sound";
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function read(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Modo privado sin almacenamiento: la preferencia dura lo que dure la pestaña.
  }
  listeners.forEach((listener) => listener());
}

/** Cómo avisa este dispositivo de un pago: callado, con campanita o diciéndolo. */
export type BocinaMode = "silence" | "chime" | "voice";
const BOCINA_MODES: readonly BocinaMode[] = ["silence", "chime", "voice"];
const MODE_KEY = "fiado.bocina";
const SAY_NAME_KEY = "fiado.bocina.nombre";
const ANNOUNCED_KEY = "fiado.bocina.dichos";

/** Quien había apagado el sonido antes de la bocina sigue en silencio; los demás, con voz. */
function readMode(): BocinaMode {
  const saved = read(MODE_KEY, "");
  if ((BOCINA_MODES as readonly string[]).includes(saved)) return saved as BocinaMode;
  return read(SOUND_KEY, "on") === "off" ? "silence" : "voice";
}

export function bocinaMode(): BocinaMode {
  return readMode();
}

export function useBocinaMode(): [BocinaMode, (mode: BocinaMode) => void] {
  const mode = useSyncExternalStore<BocinaMode>(subscribe, readMode, () => "voice");
  return [mode, (next) => write(MODE_KEY, next)];
}

/** Por defecto la bocina dice solo el monto: el nombre lo activa quien usa el dispositivo. */
export function sayNameEnabled(): boolean {
  return read(SAY_NAME_KEY, "off") === "on";
}

export function useSayName(): [boolean, (enabled: boolean) => void] {
  const enabled = useSyncExternalStore(subscribe, sayNameEnabled, () => false);
  return [enabled, (next) => write(SAY_NAME_KEY, next ? "on" : "off")];
}

/** Con qué voz se dice un pago: los audios de Fiado o la voz que trae el teléfono. */
export type BocinaVoice = "fiado" | "phone";
const VOICE_KEY = "fiado.bocina.voz";

/** Por defecto, la Voz de Fiado; si sus audios no están, habla el teléfono como siempre. */
export function bocinaVoice(): BocinaVoice {
  return read(VOICE_KEY, "fiado") === "phone" ? "phone" : "fiado";
}

export function useBocinaVoice(): [BocinaVoice, (voice: BocinaVoice) => void] {
  const voice = useSyncExternalStore<BocinaVoice>(subscribe, bocinaVoice, () => "fiado");
  return [voice, (next) => write(VOICE_KEY, next)];
}

/** Los avisos que este dispositivo ya atendió: «una sola vez» es por dispositivo. */
export function announcedCursors(): string[] {
  try {
    const saved: unknown = JSON.parse(read(ANNOUNCED_KEY, "[]"));
    return Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function saveAnnouncedCursors(cursors: readonly string[]): void {
  write(ANNOUNCED_KEY, JSON.stringify(cursors));
}
