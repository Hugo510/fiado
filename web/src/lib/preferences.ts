"use client";

import { useSyncExternalStore } from "react";

/** Preferencias del dispositivo. Viven en localStorage: no son datos del negocio. */

export type Theme = "system" | "light" | "dark";
const THEME_KEY = "fiado.theme";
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

export function applyTheme(theme: Theme): void {
  // tokens.css nombra los temas «claro» y «oscuro»; sin atributo manda el sistema.
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme === "dark" ? "oscuro" : "claro";
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore(
    subscribe,
    () => read(THEME_KEY, "system") as Theme,
    () => "system" as Theme,
  );
  return [
    theme,
    (next) => {
      applyTheme(next);
      write(THEME_KEY, next);
    },
  ];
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

/** Se ejecuta antes de pintar, para que el tema elegido no parpadee al abrir. */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t==="dark"?"oscuro":"claro"}catch(e){}`;
