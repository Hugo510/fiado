// Audio de la versión 2 con ElevenLabs: narración por bloque (con la hora de cada letra),
// efectos de sonido y música instrumental. La llave se lee como en voz.mjs y nunca se imprime.
//
//   node video/voz2.mjs narrar [bloque…]   un audio por bloque de guion-v2.json
//   node video/voz2.mjs efectos            transición y «ding» de caja
//   node video/voz2.mjs musica             pista instrumental de fondo
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AUDIOS, REPO, VIDEO } from "./lib/rutas.mjs";

const API = "https://api.elevenlabs.io";
const DESTINO = path.join(AUDIOS, "v2");
const FORMATO = "mp3_44100_128";

function llave() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY;
  const archivo = process.env.FIADO_ELEVENLABS ?? path.resolve(REPO, "..", "fiado-secretos", "elevenlabs.env");
  const match = existsSync(archivo) && /^\s*ELEVENLABS_API_KEY\s*=\s*"?([^"\s]+)"?\s*$/m.exec(readFileSync(archivo, "utf8").replace(/^﻿/, ""));
  if (!match) throw new Error("Falta ELEVENLABS_API_KEY.");
  return match[1];
}

async function llamar(ruta, cuerpo) {
  const respuesta = await fetch(`${API}${ruta}`, {
    method: cuerpo ? "POST" : "GET",
    headers: { "xi-api-key": llave(), ...(cuerpo ? { "content-type": "application/json" } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  if (respuesta.ok) return respuesta;
  // Del error solo se muestra lo que respondió ElevenLabs: nunca la llave.
  let detalle = respuesta.statusText;
  try {
    const json = await respuesta.json();
    detalle = json?.detail?.message ?? json?.detail?.status ?? JSON.stringify(json?.detail ?? json);
  } catch {
    // Se queda el estado.
  }
  throw new Error(`ElevenLabs respondió ${respuesta.status} en ${ruta.split("?")[0]}: ${detalle}`);
}

async function usados() {
  try {
    return (await (await llamar("/v1/user/subscription")).json()).character_count;
  } catch {
    return null;
  }
}

const EFECTOS = {
  transicion: { text: "soft short airy whoosh transition, subtle, clean, no reverb tail", duration_seconds: 0.8 },
  ding: { text: "single bright cash register bell ding, clean, short", duration_seconds: 1.0 },
};
const MUSICA = {
  prompt: "Warm, optimistic instrumental background bed for a product explainer video. Light marimba and acoustic guitar with soft hand percussion, gentle Latin feel, steady and unobtrusive, no vocals, no big drops.",
  music_length_ms: 170_000,
  force_instrumental: true,
};

mkdirSync(DESTINO, { recursive: true });
const [orden, ...resto] = process.argv.slice(2);
const antes = await usados();
if (orden === "narrar") {
  const guion = JSON.parse(readFileSync(path.join(VIDEO, "guion-v2.json"), "utf8"));
  if (!guion.voz?.id) throw new Error("guion-v2.json no tiene la voz elegida.");
  const bloques = guion.bloques;
  for (const [i, bloque] of bloques.entries()) {
    if (resto.length && !resto.includes(bloque.id)) continue;
    const cuerpo = {
      text: bloque.narracion,
      model_id: guion.modelo,
      // El texto de antes y de después da continuidad de un bloque al siguiente.
      ...(bloques[i - 1] ? { previous_text: bloques[i - 1].narracion } : {}),
      ...(bloques[i + 1] ? { next_text: bloques[i + 1].narracion } : {}),
    };
    const ruta = `/v1/text-to-speech/${guion.voz.id}/with-timestamps?output_format=${FORMATO}`;
    let respuesta;
    try {
      respuesta = await llamar(ruta, cuerpo);
    } catch (error) {
      // Si el modelo no admite el contexto, se pide sin él.
      console.log(`${bloque.id}: sin contexto (${error.message})`);
      respuesta = await llamar(ruta, { text: cuerpo.text, model_id: cuerpo.model_id });
    }
    const datos = await respuesta.json();
    writeFileSync(path.join(DESTINO, `${bloque.id}.mp3`), Buffer.from(datos.audio_base64, "base64"));
    writeFileSync(path.join(DESTINO, `${bloque.id}.json`), JSON.stringify({ texto: bloque.narracion, letras: datos.alignment ?? null }));
    console.log(`${bloque.id}: ${respuesta.headers.get("character-cost") ?? "?"} créditos, letras ${datos.alignment ? "sí" : "no"}`);
  }
} else if (orden === "efectos") {
  for (const [nombre, cuerpo] of Object.entries(EFECTOS)) {
    const respuesta = await llamar(`/v1/sound-generation?output_format=${FORMATO}`, { ...cuerpo, prompt_influence: 0.5 });
    writeFileSync(path.join(DESTINO, `efecto-${nombre}.mp3`), Buffer.from(await respuesta.arrayBuffer()));
    console.log(`efecto-${nombre}: ${respuesta.headers.get("character-cost") ?? "?"} créditos`);
  }
} else if (orden === "musica") {
  const respuesta = await llamar(`/v1/music?output_format=${FORMATO}`, MUSICA);
  writeFileSync(path.join(DESTINO, "musica.mp3"), Buffer.from(await respuesta.arrayBuffer()));
  console.log(`musica: ${respuesta.headers.get("character-cost") ?? "?"} créditos`);
} else {
  console.log("Uso: node video/voz2.mjs narrar [bloque…] | efectos | musica");
}
const despues = await usados();
if (antes != null && despues != null) console.log(`Cuenta: de ${antes} a ${despues} (${despues - antes} créditos en esta corrida).`);
