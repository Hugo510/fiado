/** Sonidos del mostrador, generados en el navegador y sin archivos. */

type Note = readonly [frequency: number, delay: number, type?: OscillatorType];

let shared: AudioContext | null = null;

/** El contexto de audio de la bocina: lo comparten la campanita y la Voz de Fiado. */
export function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioContextClass =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  // Un solo contexto: el que se desbloqueó con el toque de «Activar la bocina».
  if (!shared || shared.state === "closed") shared = new AudioContextClass();
  return shared;
}

function play(notes: readonly Note[], length: number): void {
  try {
    const context = audioContext();
    if (!context) return;
    void context.resume();
    const now = context.currentTime;
    notes.forEach(([frequency, delay, type = "sine"]) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.25, now + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + length);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(now + delay);
      oscillator.stop(now + delay + length + 0.05);
    });
  } catch {
    // El navegador puede bloquear el audio antes del primer toque: el aviso visual basta.
  }
}

/** Dentro de un toque: deja el audio permitido para el resto de la sesión. */
export function unlockAudio(): void {
  try {
    void audioContext()?.resume();
  } catch {
    // Sin audio en este navegador: la bocina avisa solo en pantalla.
  }
}

/** Campanita de "pagado": dos notas cortas que suben. */
export function playPaidChime(): void {
  play(
    [
      [880, 0],
      [1318.5, 0.14],
    ],
    0.45,
  );
}

/** Un pago que quedó «Por revisar»: dos notas graves que bajan. No se parece a la campanita. */
export function playHeldTone(): void {
  play(
    [
      [392, 0, "triangle"],
      [293.66, 0.22, "triangle"],
    ],
    0.5,
  );
}
