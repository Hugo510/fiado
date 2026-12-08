import { pickSpanishVoice } from "@/lib/bocina";
import { playPaidChime, unlockAudio } from "./chime";

/**
 * La voz de la bocina: `speechSynthesis` del navegador, sin librerías. Las
 * frases se encolan en la fila del propio navegador, así que nunca se enciman.
 * Si no hay voz en español, o la voz falla, suena la campanita.
 */

type Listener = () => void;
const listeners = new Set<Listener>();
let unlocked = false;

function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
}

export function subscribeVoice(listener: Listener): () => void {
  listeners.add(listener);
  const engine = synth();
  // La lista de voces llega tarde en varios navegadores: avisa cuando cambia.
  engine?.addEventListener?.("voiceschanged", listener);
  return () => {
    listeners.delete(listener);
    engine?.removeEventListener?.("voiceschanged", listener);
  };
}

/** Ya hubo un toque en esta sesión: el navegador deja sonar. */
export function bocinaUnlocked(): boolean {
  return unlocked;
}

function spanishVoice(): SpeechSynthesisVoice | null {
  try {
    return pickSpanishVoice(synth()?.getVoices() ?? []);
  } catch {
    return null;
  }
}

export function spanishVoiceAvailable(): boolean {
  return spanishVoice() !== null;
}

/**
 * Se llama dentro del toque de «Activar la bocina» o «Probar la bocina»: el
 * navegador exige un gesto antes de permitir audio y voz.
 */
export function unlockBocina(): void {
  unlockAudio();
  try {
    const engine = synth();
    if (engine) {
      // Una frase vacía dentro del gesto deja permitida la voz en iPhone.
      const silent = new SpeechSynthesisUtterance("");
      silent.volume = 0;
      engine.speak(silent);
    }
  } catch {
    // Sin voz: queda la campanita.
  }
  unlocked = true;
  listeners.forEach((listener) => listener());
}

/**
 * Dice las frases en fila. Devuelve false si no hay voz en español: quien
 * llama decide entonces la campanita. Si una frase falla al decirse, suena la
 * campanita en su lugar.
 */
export function speakInOrder(phrases: readonly string[]): boolean {
  const engine = synth();
  const voice = spanishVoice();
  if (!engine || !voice) return false;
  try {
    for (const phrase of phrases) {
      const utterance = new SpeechSynthesisUtterance(phrase);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.addEventListener("error", (event) => {
        // Cancelar o interrumpir es decisión de la aplicación, no una falla.
        if (event.error !== "canceled" && event.error !== "interrupted") playPaidChime();
      });
      engine.speak(utterance);
    }
    return true;
  } catch {
    return false;
  }
}

/** Calla lo que falte por decir: al pasar a silencio o cerrar sesión. */
export function stopSpeaking(): void {
  try {
    synth()?.cancel();
  } catch {
    // Nada que callar.
  }
}
