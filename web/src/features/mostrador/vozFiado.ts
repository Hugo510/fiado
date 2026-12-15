import { manifestIsComplete, PAUSE, VOICE_MANIFEST_PATH, type VoiceManifest } from "@/lib/voz";
import { audioContext } from "./chime";

/**
 * La «Voz de Fiado»: audios pregrabados que se reproducen en fila con Web
 * Audio. El interruptor son los propios audios: sin manifiesto, o con uno
 * incompleto, esta voz no existe y la bocina usa la voz del teléfono.
 */

/** Silencio entre dos palabras de la misma frase, ya recortado el de cada clip. */
const WORD_GAP_SECONDS = 0.03;
/** El respiro corto entre dos frases. */
const PAUSE_SECONDS = 0.3;
/** Entre un pago y el siguiente. */
const BETWEEN_SEQUENCES_MS = 350;
/** Por debajo de esto, la orilla de un clip cuenta como silencio. */
const SILENCE_LEVEL = 0.006;
const EDGE_PADDING_SECONDS = 0.012;

type Status = "unknown" | "missing" | "ready";

interface Clip {
  readonly buffer: AudioBuffer;
  /** Dónde empieza y cuánto dura la voz dentro del audio, sin el silencio de las orillas. */
  readonly offset: number;
  readonly duration: number;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let status: Status = "unknown";
let loading: Promise<void> | null = null;
let encoded: Map<string, ArrayBuffer> | null = null;
let decoding: Promise<void> | null = null;
const clips = new Map<string, Clip>();
let playing: AudioBufferSourceNode[] = [];
let queue: Promise<unknown> = Promise.resolve();
/** Sube al callar: lo que estaba en fila con el número anterior ya no suena. */
let generation = 0;

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function subscribeFiadoVoice(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Los audios existen y están completos: la aplicación puede ofrecer esta voz. */
export function fiadoVoiceAvailable(): boolean {
  return status === "ready";
}

/** Ya se puede reproducir ahora mismo: los audios están cargados y descifrados. */
export function fiadoVoiceLoaded(): boolean {
  return status === "ready" && encoded !== null && clips.size >= encoded.size;
}

/**
 * Busca el manifiesto y baja los audios. Se llama una vez por sesión; si algo
 * falta o falla, la voz queda como ausente y no se vuelve a intentar.
 */
export function loadFiadoVoice(): Promise<void> {
  loading ??= (async () => {
    try {
      const response = await fetch(VOICE_MANIFEST_PATH);
      // Un sitio estático puede responder 200 con una página: se valida el contenido.
      const manifest: unknown = response.ok ? await response.json() : null;
      if (!manifestIsComplete(manifest)) throw new Error("sin audios");
      encoded = await download(manifest);
      status = "ready";
    } catch {
      status = "missing";
      encoded = null;
    }
    notify();
    // Si la bocina ya estaba activada, los audios quedan listos para sonar.
    void decodeFiadoVoice();
  })();
  return loading;
}

async function download(manifest: VoiceManifest): Promise<Map<string, ArrayBuffer>> {
  const base = VOICE_MANIFEST_PATH.slice(0, VOICE_MANIFEST_PATH.lastIndexOf("/") + 1);
  const entries = await Promise.all(
    Object.entries(manifest.clips).map(async ([id, clip]) => {
      const response = await fetch(`${base}${clip.file}`);
      if (!response.ok) throw new Error("falta un audio");
      return [id, await response.arrayBuffer()] as const;
    }),
  );
  return new Map(entries);
}

/** Dónde empieza y dónde termina la voz: sin el silencio que el MP3 deja en las orillas. */
function trimmed(buffer: AudioBuffer): Clip {
  let first = buffer.length;
  let last = -1;
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const samples = buffer.getChannelData(channel);
    let start = 0;
    while (start < samples.length && Math.abs(samples[start]) < SILENCE_LEVEL) start += 1;
    let end = samples.length - 1;
    while (end > start && Math.abs(samples[end]) < SILENCE_LEVEL) end -= 1;
    if (start < samples.length) {
      first = Math.min(first, start);
      last = Math.max(last, end);
    }
  }
  if (last < first) return { buffer, offset: 0, duration: buffer.duration };
  const offset = Math.max(0, first / buffer.sampleRate - EDGE_PADDING_SECONDS);
  const end = Math.min(buffer.duration, (last + 1) / buffer.sampleRate + EDGE_PADDING_SECONDS);
  return { buffer, offset, duration: end - offset };
}

/**
 * Deja los audios listos para sonar. Se llama dentro del toque de «Activar la
 * bocina»; hasta que termina, los pagos los dice la voz del teléfono.
 */
export function decodeFiadoVoice(): Promise<void> {
  if (status !== "ready" || !encoded) return Promise.resolve();
  const context = audioContext();
  if (!context) return Promise.resolve();
  const source = encoded;
  decoding ??= (async () => {
    try {
      await Promise.all(
        [...source].map(async ([id, bytes]) => {
          // decodeAudioData se queda con los bytes: se le pasa una copia.
          clips.set(id, trimmed(await context.decodeAudioData(bytes.slice(0))));
        }),
      );
    } catch {
      // Un audio que el teléfono no sabe leer: esta voz no se usa.
      status = "missing";
      clips.clear();
    }
    notify();
  })();
  return decoding;
}

/** Programa una secuencia en el contexto de audio y avisa cuando termina de sonar. */
function playOne(sequence: readonly string[]): Promise<void> {
  const context = audioContext();
  if (!context) return Promise.resolve();
  void context.resume();
  let when = context.currentTime + 0.06;
  const sources: AudioBufferSourceNode[] = [];
  for (const id of sequence) {
    if (id === PAUSE) {
      when += PAUSE_SECONDS;
      continue;
    }
    const clip = clips.get(id);
    if (!clip) continue;
    const source = context.createBufferSource();
    source.buffer = clip.buffer;
    source.connect(context.destination);
    source.start(when, clip.offset, clip.duration);
    sources.push(source);
    when += clip.duration + WORD_GAP_SECONDS;
  }
  playing = sources;
  // Quien prueba la aplicación puede escuchar qué clips se pidieron, sin oír el audio.
  window.dispatchEvent(new CustomEvent("fiado:bocina", { detail: { clips: [...sequence] } }));
  const milliseconds = Math.max(0, (when - context.currentTime) * 1000);
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds + BETWEEN_SEQUENCES_MS));
}

/**
 * Pone una secuencia de clips en la fila: suena completa, en orden y sin
 * encimarse con la anterior. Devuelve null si esta voz no puede decirla ahora
 * (quien llama usa entonces la voz del teléfono); si puede, una promesa que se
 * cumple cuando termina de sonar.
 */
export function sayWithFiadoVoice(sequence: readonly string[]): Promise<void> | null {
  if (!fiadoVoiceLoaded()) return null;
  if (sequence.some((id) => id !== PAUSE && !clips.has(id))) return null;
  const mine = generation;
  const done = queue.then(() => (mine === generation ? playOne(sequence) : undefined));
  queue = done.catch(() => undefined);
  return done;
}

/** Pone en la misma fila algo que no es un clip (el nombre, con la voz del teléfono). */
export function afterFiadoVoice(task: () => Promise<void> | void): void {
  const mine = generation;
  queue = queue.then(() => (mine === generation ? task() : undefined)).catch(() => undefined);
}

/** Calla lo que suena y lo que falta: al pasar a silencio o cambiar de voz. */
export function stopFiadoVoice(): void {
  generation += 1;
  for (const source of playing) {
    try {
      source.stop();
    } catch {
      // Ya había terminado.
    }
  }
  playing = [];
}
