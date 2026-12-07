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

export function soundEnabled(): boolean {
  return read(SOUND_KEY, "on") === "on";
}

export function useSound(): [boolean, (enabled: boolean) => void] {
  const enabled = useSyncExternalStore(
    subscribe,
    () => read(SOUND_KEY, "on") === "on",
    () => true,
  );
  return [enabled, (next) => write(SOUND_KEY, next ? "on" : "off")];
}
