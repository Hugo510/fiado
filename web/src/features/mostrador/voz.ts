import { paymentPhrase, pickSpanishVoice, spokenName, type SpokenPayment } from "@/lib/bocina";
import { bocinaMode, bocinaVoice } from "@/lib/preferences";
import { PAUSE, paymentClips } from "@/lib/voz";
import { playHeldTone, playPaidChime, unlockAudio } from "./chime";
import {
  afterFiadoVoice,
  decodeFiadoVoice,
  fiadoVoiceAvailable,
  fiadoVoiceLoaded,
  sayWithFiadoVoice,
  stopFiadoVoice,
  subscribeFiadoVoice,
} from "./vozFiado";

/**
 * La voz de la bocina. Hay dos: la «Voz de Fiado», con audios pregrabados, y la
 * voz del teléfono (`speechSynthesis` del navegador, sin librerías). Si los
 * audios no están, o quien usa el dispositivo prefiere la del teléfono, habla
 * el teléfono; si no hay voz en español, o la voz falla, suena la campanita.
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
  const unsubscribeFiado = subscribeFiadoVoice(listener);
  return () => {
    unsubscribeFiado();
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

/** La Voz de Fiado es la que va a hablar: sus audios existen y es la elegida. */
export function usingFiadoVoice(): boolean {
  return bocinaVoice() === "fiado" && fiadoVoiceAvailable();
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
  // Dentro del mismo toque quedan listos los audios de la Voz de Fiado.
  void decodeFiadoVoice();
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

/** Lo más que se espera a que el teléfono termine de decir un nombre. */
const NAME_TIMEOUT_MS = 4000;

/** Dice una frase con la voz del teléfono y espera a que termine. Sin voz, no dice nada. */
function speakAndWait(phrase: string): Promise<void> {
  const engine = synth();
  const voice = spanishVoice();
  if (!engine || !voice) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const utterance = new SpeechSynthesisUtterance(phrase);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.addEventListener("end", () => resolve());
      utterance.addEventListener("error", () => resolve());
      window.setTimeout(resolve, NAME_TIMEOUT_MS);
      engine.speak(utterance);
    } catch {
      resolve();
    }
  });
}

/**
 * Dice los pagos en fila. Con la Voz de Fiado suenan sus clips: «Recibiste
 * cien pesos»; el nombre del cliente no se puede pregrabar, así que, si este
 * dispositivo pidió decirlo, lo dice aparte la voz del teléfono: «De Lupita».
 * Sin esos audios habla el teléfono, como siempre. Devuelve false si ninguna
 * voz pudo: quien llama decide entonces la campanita.
 */
export function sayPayments(payments: readonly SpokenPayment[], sayName: boolean): boolean {
  if (payments.length === 0) return true;
  if (bocinaVoice() === "fiado" && fiadoVoiceLoaded()) {
    let said = false;
    for (const payment of payments) {
      if (!sayWithFiadoVoice(paymentClips(payment))) continue;
      said = true;
      const who = sayName ? spokenName(payment.customerName) : "";
      if (who) afterFiadoVoice(() => speakAndWait(`De ${who}.`));
    }
    if (said) return true;
  }
  const phrases = payments.flatMap((payment) => {
    try {
      return [paymentPhrase(payment, sayName)];
    } catch {
      return []; // Un monto que no se puede decir no se dice a medias: queda en pantalla.
    }
  });
  return phrases.length > 0 && speakInOrder(phrases);
}

/**
 * Un pago que quedó «Por revisar»: suena su tono, que no se parece a la
 * campanita, y la Voz de Fiado dice «Pago por revisar», sin monto ni nombre.
 * La voz del teléfono no lo lee.
 */
export function announceHeld(): void {
  const mode = bocinaMode();
  if (mode === "silence") return;
  playHeldTone();
  // Tres respiros: lo que tarda el tono en terminar.
  if (mode === "voice" && bocinaVoice() === "fiado") {
    sayWithFiadoVoice([PAUSE, PAUSE, PAUSE, "pago-por-revisar"]);
  }
}

/** Calla lo que falte por decir: al pasar a silencio o cerrar sesión. */
export function stopSpeaking(): void {
  stopFiadoVoice();
  try {
    synth()?.cancel();
  } catch {
    // Nada que callar.
  }
}
