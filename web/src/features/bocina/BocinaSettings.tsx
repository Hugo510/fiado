"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { BotonSecundario, TRAZO } from "@/components/ui/botones";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Interruptor } from "@/components/ui/Interruptor";
import { Selector } from "@/components/ui/Selector";
import { playPaidChime } from "@/features/mostrador/chime";
import { sayPayments, stopSpeaking, unlockBocina } from "@/features/mostrador/voz";
import { decodeFiadoVoice } from "@/features/mostrador/vozFiado";
import { cx } from "@/lib/cx";
import {
  useBocinaMode,
  useBocinaVoice,
  useSayName,
  type BocinaMode,
  type BocinaVoice,
} from "@/lib/preferences";
import { BOCINA_ON, BOCINA_PAUSED, useBocina } from "./useBocina";

const MODES: ReadonlyArray<readonly [BocinaMode, string]> = [
  ["voice", "Voz: dice el pago"],
  ["chime", "Campanita"],
  ["silence", "Silencio"],
];

const VOICES: ReadonlyArray<readonly [BocinaVoice, string]> = [
  ["fiado", "Voz de Fiado"],
  ["phone", "Voz del teléfono"],
];

/** Un pago de ejemplo, con nombre inventado: es lo que dice «Probar la bocina». */
const SAMPLE = { customerName: "Lupita", amountCents: 10_000 };

/** Ajustes de la bocina. Son de este dispositivo: cada teléfono tiene los suyos. */
export function BocinaSettings() {
  const [mode, setMode] = useBocinaMode();
  const [sayName, setSayName] = useSayName();
  const [voice, setVoice] = useBocinaVoice();
  const bocina = useBocina();
  const withFiadoVoice = bocina.fiadoVoiceAvailable && voice === "fiado";

  const test = async () => {
    // El toque de probar también deja activada la bocina en esta sesión.
    unlockBocina();
    // Recién activada, los audios de la Voz de Fiado tardan un instante en quedar listos.
    if (mode === "voice" && withFiadoVoice) await decodeFiadoVoice();
    if (mode === "voice" && sayPayments([SAMPLE], sayName)) return;
    playPaidChime();
  };

  return (
    <section
      aria-labelledby="bocina"
      className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3"
    >
      <div className="grid gap-1">
        <h2 id="bocina" className="text-subtitulo">
          Bocina de cobros
        </h2>
        <p className="text-nota text-tinta-suave">
          En este dispositivo. Cada pago se avisa una sola vez; los que llegaron hace más de un
          minuto se muestran sin sonar.
        </p>
      </div>

      <Selector
        label="Cuando llega un pago"
        title="Cuando llega un pago"
        value={mode}
        options={MODES}
        onChange={(next) => {
          setMode(next);
          if (next !== "voice") stopSpeaking();
        }}
      />

      {mode === "voice" && (
        <>
          {bocina.fiadoVoiceAvailable && (
            <Selector
              label="Con qué voz"
              title="Con qué voz"
              value={voice}
              options={VOICES}
              onChange={(next) => {
                stopSpeaking();
                setVoice(next);
              }}
            />
          )}
          <Interruptor
            title="Decir el nombre del cliente"
            note={
              withFiadoVoice
                ? sayName
                  ? "Dice «Recibiste cien pesos» y luego, con la voz del teléfono, «De Lupita». Lo oye quien esté cerca."
                  : "Dice solo el monto: «Recibiste cien pesos»."
                : sayName
                  ? "Dice «Lupita pagó cien pesos». Lo oye quien esté cerca."
                  : "Dice solo el monto: «Cien pesos»."
            }
            checked={sayName}
            onChange={setSayName}
          />
          {bocina.unlocked && !bocina.voiceAvailable && (
            <p role="status" className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-nota font-bold text-tinta">
              Este teléfono no tiene voz en español: sonará la campanita.
            </p>
          )}
        </>
      )}

      {mode !== "silence" && <BotonSecundario onClick={() => void test()}>Probar la bocina</BotonSecundario>}

      <p role="status" className="text-etiqueta text-tinta">
        {bocina.active ? BOCINA_ON : BOCINA_PAUSED}
        {bocina.pausedBecause && (
          <span className="block text-nota font-bold text-tinta-suave">{bocina.pausedBecause}</span>
        )}
      </p>

      <Link href="/mostrador/" className={cx(CLASE_FILA, "pl-3")}>
        <span className="grid min-w-0 flex-1">
          <span className="text-nombre">Abrir el modo mostrador</span>
          <span className="text-nota text-tinta-suave">
            Para dejar el teléfono parado junto a la caja.
          </span>
        </span>
        <ChevronRight className="size-5 text-tinta" strokeWidth={TRAZO} aria-hidden />
      </Link>
    </section>
  );
}
