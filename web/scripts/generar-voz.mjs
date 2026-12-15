#!/usr/bin/env node
// Genera, una sola vez, los audios de la «Voz de Fiado» con ElevenLabs.
//
//   npm run voz                 sin ELEVENLABS_VOICE_ID: lista las voces en español de la
//                               cuenta y deja 3 muestras en web/voz-muestras/ para elegir
//   npm run voz                 con ELEVENLABS_VOICE_ID: genera los clips que falten
//   npm run voz -- --plan       dice qué se grabaría y cuántos caracteres, sin usar la red
//   npm run voz -- --voces      vuelve a listar voces y a dejar muestras
//   npm run voz -- --rehacer n-1,con    vuelve a grabar solo esos clips
//   npm run voz -- --forzar     vuelve a grabar todo (por ejemplo, al cambiar de voz)
//
// Variables de entorno:
//   ELEVENLABS_API_KEY          la llave; solo se lee de aquí y nunca se imprime ni se guarda
//   ELEVENLABS_VOICE_ID         la voz elegida
//   ELEVENLABS_MODEL_ID         por omisión eleven_multilingual_v2
//   ELEVENLABS_OUTPUT_FORMAT    por omisión mp3_22050_32 (MP3 ligero; suena en cualquier teléfono)
//
// A ElevenLabs solo se mandan las palabras del catálogo (números y avisos):
// nunca nombres, celulares ni montos de clientes.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLIP_IDS, CLIP_TEXTS, VOICE_PACK } from "../src/lib/voz.ts";

const API = "https://api.elevenlabs.io";
const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK_DIR = path.join(WEB_DIR, "public", "voz", VOICE_PACK);
const MANIFEST_FILE = path.join(PACK_DIR, "manifest.json");
const SAMPLES_DIR = path.join(WEB_DIR, "voz-muestras");
const SAMPLE_TEXT = "Recibiste ochenta y cinco pesos con cincuenta centavos.";
const SAMPLE_COUNT = 3;
const SIZE_GOAL_BYTES = 1_500_000;
const PARALLEL = 2;
const RETRIES = 4;
/** Misma semilla y mismos ajustes en todos los clips: que suenen a una sola toma. */
const SEED = 2026;
const VOICE_SETTINGS = { stability: 0.6, similarity_boost: 0.8, style: 0, use_speaker_boost: true };

const MODEL = process.env.ELEVENLABS_MODEL_ID || "eleven_multilingual_v2";
const FORMAT = process.env.ELEVENLABS_OUTPUT_FORMAT || "mp3_22050_32";

/** La extensión del archivo según el formato. Solo formatos comprimidos. */
export function extensionFor(format) {
  if (format.startsWith("mp3_")) return "mp3";
  if (format.startsWith("opus_")) return "opus";
  throw new Error(`Formato no admitido: ${format}. Usa uno mp3_* u opus_*.`);
}

/**
 * Windows reserva estos nombres sin importar mayúsculas ni extensión: «con.mp3»
 * no es un archivo, es la consola. Lo que se escribe ahí se pierde sin error.
 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
/** Solo nombres de archivo simples, como los acepta la aplicación al leer el manifiesto. */
const SIMPLE_FILE_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

/** Si Windows trataría este nombre de archivo como un dispositivo y no como un archivo. */
export function isWindowsReserved(fileName) {
  // Cuenta lo que va antes del primer punto, sin los espacios del final.
  const stem = fileName.split(".")[0].replace(/ +$/, "");
  return WINDOWS_RESERVED.test(stem);
}

/**
 * El nombre del archivo de un clip. El identificador del clip no cambia («con»);
 * solo el archivo esquiva los nombres reservados de Windows («con_.mp3»). La
 * aplicación baja cada audio por el nombre que quedó en el manifiesto.
 */
export function clipFileName(id, extension) {
  const stem = isWindowsReserved(id) ? `${id}_` : id;
  return `${stem}.${extension}`;
}

/**
 * Los archivos del manifiesto que no sirven: nombre reservado, no existe o pesa
 * cero bytes. Devuelve una línea por problema; vacío si todo está bien.
 */
export function manifestProblems(manifest, directory) {
  const problems = [];
  for (const [id, clip] of Object.entries(manifest?.clips ?? {})) {
    const file = clip?.file;
    if (typeof file !== "string" || !SIMPLE_FILE_NAME.test(file)) {
      problems.push(`${id}: el manifiesto no trae un nombre de archivo válido`);
      continue;
    }
    // En Windows un nombre reservado «existe» aunque no haya archivo: por eso va antes.
    if (isWindowsReserved(file)) {
      problems.push(`${id}: «${file}» es un nombre reservado de Windows`);
      continue;
    }
    const full = path.join(directory, file);
    if (!existsSync(full) || !statSync(full).isFile()) problems.push(`${id}: falta el archivo ${file}`);
    else if (statSync(full).size === 0) problems.push(`${id}: el archivo ${file} pesa 0 bytes`);
  }
  return problems;
}

/**
 * Un manifiesto anterior puede traer un clip con otro nombre de archivo
 * («con.mp3»). Si ese archivo existe de verdad, se renombra al nombre nuevo y
 * no se vuelve a grabar; si no (en Windows era la consola), devuelve false.
 */
export function adoptOldFile(directory, oldFile, newFile) {
  if (typeof oldFile !== "string" || !SIMPLE_FILE_NAME.test(oldFile) || oldFile === newFile) return false;
  try {
    const from = path.join(directory, oldFile);
    const stats = statSync(from);
    if (!stats.isFile() || stats.size === 0) return false;
    renameSync(from, path.join(directory, newFile));
    return statSync(path.join(directory, newFile)).size > 0;
  } catch {
    return false;
  }
}

/** Quita el archivo viejo de un clip que cambió de nombre, si quedó alguno. */
function dropOldFile(directory, oldFile, newFile) {
  if (typeof oldFile !== "string" || !SIMPLE_FILE_NAME.test(oldFile) || oldFile === newFile) return;
  try {
    const from = path.join(directory, oldFile);
    if (statSync(from).isFile()) rmSync(from);
  } catch {
    // No existía, o Windows no deja tocarlo: no estorba al manifiesto.
  }
}

/** Falla si el manifiesto apunta a un archivo que no existe o está vacío. */
function verifyManifest() {
  const manifest = readManifest();
  if (!manifest) throw new Error(`No se pudo leer ${path.relative(WEB_DIR, MANIFEST_FILE)}.`);
  const problems = manifestProblems(manifest, PACK_DIR);
  if (problems.length > 0) {
    throw new Error(
      `El manifiesto apunta a ${problems.length} archivo(s) que no sirven:\n` +
        problems.map((line) => `  ✗ ${line}`).join("\n") +
        "\nVuelve a correr «npm run voz»: solo se graba lo que falta.",
    );
  }
  const missing = CLIP_IDS.filter((id) => !manifest.clips?.[id]);
  if (missing.length > 0) {
    throw new Error(`Faltan ${missing.length} clips en el manifiesto: ${missing.join(", ")}.`);
  }
  const count = Object.keys(manifest.clips).length;
  console.log(`Verificado: los ${count} archivos del manifiesto existen y pesan más de 0 bytes.`);
}

/**
 * Lo que va antes y después de cada clip en una frase real. ElevenLabs lo usa
 * para la entonación (previous_text y next_text); no se graba ni se cobra aparte.
 */
export function contextFor(id) {
  if (id.startsWith("n-")) return { previous: "Recibiste ", next: " pesos." };
  if (id === "cien") return { previous: "Recibiste ", next: " pesos." };
  if (id === "ciento" || id.startsWith("c-")) return { previous: "Recibiste ", next: " cincuenta pesos." };
  if (id === "mil") return { previous: "Recibiste dos ", next: " quinientos pesos." };
  if (id === "peso") return { previous: "Recibiste un ", next: "." };
  if (id === "pesos") return { previous: "Recibiste cien ", next: "." };
  if (id === "con") return { previous: "Recibiste cien pesos ", next: " cincuenta centavos." };
  if (id === "centavo") return { previous: "Recibiste un peso con un ", next: "" };
  if (id === "centavos") return { previous: "Recibiste cien pesos con cincuenta ", next: "" };
  if (id === "recibiste" || id === "hoy-cobraste") return { previous: "", next: " cien pesos." };
  return { previous: "", next: "" };
}

/** Qué tan mexicana y en español parece una voz, por sus etiquetas. Cero: no es español. */
export function spanishScore(voice) {
  const labels = voice.labels ?? {};
  const verified = Array.isArray(voice.verified_languages) ? voice.verified_languages : [];
  const text = [
    labels.language, labels.accent, labels.locale, voice.name, voice.description,
    ...verified.flatMap((item) => [item.language, item.accent, item.locale]),
  ].filter(Boolean).join(" ").toLowerCase(); // prettier-ignore
  const spanish = /\b(es|es-\w+|spanish|español|espanol)\b/.test(text);
  const mexican = /es-mx|mexic|méxic/.test(text);
  const latin = /latin|es-419|es-us/.test(text);
  if (!spanish && !mexican && !latin) return 0;
  return 1 + (mexican ? 4 : 0) + (latin ? 2 : 0) + (labels.language === "es" ? 1 : 0);
}

function describe(voice) {
  const labels = voice.labels ?? {};
  const tags = [labels.accent, labels.gender, labels.age, labels.descriptive, labels.use_case]
    .filter(Boolean)
    .join(", ");
  return `${voice.name}${tags ? ` (${tags})` : ""}`;
}

function apiKey() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) {
    throw new Error(
      "Falta la variable de entorno ELEVENLABS_API_KEY. Expórtala en esta terminal y vuelve a correr «npm run voz».",
    );
  }
  return key;
}

async function call(pathAndQuery, init = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${API}${pathAndQuery}`, {
      ...init,
      headers: { "xi-api-key": apiKey(), ...(init.headers ?? {}) },
    });
    if (response.ok) return response;
    const retriable = response.status === 429 || response.status >= 500;
    if (retriable && attempt < RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** attempt));
      continue;
    }
    // Del error solo se muestra lo que respondió ElevenLabs: nunca la llave ni las cabeceras.
    let detail = "";
    try {
      const body = await response.json();
      detail = body?.detail?.message ?? body?.detail?.status ?? JSON.stringify(body?.detail ?? body);
    } catch {
      detail = response.statusText;
    }
    throw new Error(`ElevenLabs respondió ${response.status} en ${pathAndQuery.split("?")[0]}: ${detail}`);
  }
}

async function listVoices() {
  const voices = [];
  let token = "";
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ page_size: "100" });
    if (token) query.set("next_page_token", token);
    const body = await (await call(`/v2/voices?${query}`)).json();
    voices.push(...(body.voices ?? []));
    if (!body.has_more || !body.next_page_token) break;
    token = body.next_page_token;
  }
  return voices;
}

/** Los caracteres usados en el periodo, o null si la llave no puede consultarlos. */
async function usedCharacters() {
  try {
    const body = await (await call("/v1/user/subscription")).json();
    return typeof body.character_count === "number"
      ? { used: body.character_count, limit: body.character_limit }
      : null;
  } catch {
    return null;
  }
}

async function synthesize(voiceId, text, context) {
  const body = {
    text,
    model_id: MODEL,
    voice_settings: VOICE_SETTINGS,
    seed: SEED,
    // Ya van las palabras escritas: que no reinterprete números ni abreviaturas.
    apply_text_normalization: "off",
  };
  if (context.previous) body.previous_text = context.previous;
  if (context.next) body.next_text = context.next;
  // eleven_multilingual_v2 no admite language_code; los demás modelos sí.
  if (MODEL !== "eleven_multilingual_v2") body.language_code = "es";
  const response = await call(
    `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(FORMAT)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );
  const cost = Number(response.headers.get("character-cost"));
  return {
    audio: Buffer.from(await response.arrayBuffer()),
    cost: Number.isFinite(cost) && cost > 0 ? cost : null,
  };
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function readManifest() {
  if (!existsSync(MANIFEST_FILE)) return null;
  try {
    return JSON.parse(readFileSync(MANIFEST_FILE, "utf8"));
  } catch {
    return null;
  }
}

function plan() {
  const characters = CLIP_IDS.reduce((sum, id) => sum + CLIP_TEXTS[id].length, 0);
  console.log(`Clips del catálogo: ${CLIP_IDS.length}`);
  console.log(`Caracteres a generar si no existe ninguno: ${characters}`);
  console.log(`Muestras de voces: ${SAMPLE_COUNT} × ${SAMPLE_TEXT.length} caracteres`);
  console.log(`Modelo: ${MODEL} · formato: ${FORMAT} · carpeta: public/voz/${VOICE_PACK}/`);
  for (const id of CLIP_IDS) console.log(`  ${id.padEnd(22)} ${CLIP_TEXTS[id]}`);
}

async function showVoices() {
  const voices = await listVoices();
  const ranked = voices
    .map((voice) => ({ voice, score: spanishScore(voice) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 0) {
    console.log(`La cuenta tiene ${voices.length} voces y ninguna está marcada como español.`);
    console.log("Agrega una voz en español de México desde la biblioteca de voces de ElevenLabs");
    console.log("y vuelve a correr «npm run voz», o define ELEVENLABS_VOICE_ID con la que prefieras:");
    for (const voice of voices.slice(0, 10)) console.log(`  ${voice.voice_id}  ${describe(voice)}`);
    return;
  }
  const options = ranked.slice(0, SAMPLE_COUNT).map((item) => item.voice);
  mkdirSync(SAMPLES_DIR, { recursive: true });
  console.log(`Voces en español de la cuenta: ${ranked.length}. Muestras de las ${options.length} mejores:`);
  let cost = 0;
  for (const voice of options) {
    const file = path.join(SAMPLES_DIR, `${voice.voice_id}.${extensionFor(FORMAT)}`);
    if (!existsSync(file)) {
      const sample = await synthesize(voice.voice_id, SAMPLE_TEXT, { previous: "", next: "" });
      writeFileSync(file, sample.audio);
      cost += sample.cost ?? SAMPLE_TEXT.length;
    }
    console.log(`  ${voice.voice_id}  ${describe(voice)}`);
    console.log(`      muestra: ${path.relative(WEB_DIR, file)}`);
  }
  if (ranked.length > options.length) {
    console.log("Otras voces en español:");
    for (const { voice } of ranked.slice(SAMPLE_COUNT, 12)) console.log(`  ${voice.voice_id}  ${describe(voice)}`);
  }
  console.log(`Créditos usados en las muestras: ${cost}`);
  console.log("");
  console.log("Escucha las muestras, elige una y genera todo con:");
  console.log('  PowerShell:  $env:ELEVENLABS_VOICE_ID = "<id>"; npm run voz');
  console.log("  bash:        ELEVENLABS_VOICE_ID=<id> npm run voz");
}

async function generate(voiceId, { force, redo }) {
  const extension = extensionFor(FORMAT);
  const previous = readManifest();
  const sameTake =
    previous?.voice?.id === voiceId && previous?.model === MODEL && previous?.format === FORMAT;
  if (previous && !sameTake && !force) {
    throw new Error(
      `Ya hay audios de otra voz, modelo o formato (${previous.voice?.name ?? previous.voice?.id}, ` +
        `${previous.model}, ${previous.format}). Para rehacer todo con la nueva, corre «npm run voz -- --forzar».`,
    );
  }
  const kept = sameTake && !force ? (previous.clips ?? {}) : {};
  const clips = {};
  const pending = [];
  let renamed = 0;
  for (const id of CLIP_IDS) {
    const file = clipFileName(id, extension);
    const entry = kept[id];
    const full = path.join(PACK_DIR, file);
    const ready =
      !redo.has(id) && entry?.file === file && entry.text === CLIP_TEXTS[id] &&
      existsSync(full) && statSync(full).size > 0; // prettier-ignore
    const adopted =
      !ready && !redo.has(id) && entry?.text === CLIP_TEXTS[id] && adoptOldFile(PACK_DIR, entry.file, file);
    if (adopted) {
      renamed += 1;
      console.log(`  ↪ ${id}: ${entry.file} pasa a llamarse ${file} (no se vuelve a grabar)`);
    }
    if (ready || adopted) clips[id] = { file, text: CLIP_TEXTS[id], bytes: statSync(full).size };
    else pending.push(id);
  }
  if (pending.length === 0) {
    const total = Object.values(clips).reduce((sum, clip) => sum + clip.bytes, 0);
    if (renamed > 0) {
      const manifest = { ...previous, generatedAt: new Date().toISOString(), totalBytes: total, clips };
      writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    console.log(`Nada que generar: los ${CLIP_IDS.length} clips ya existen (${kb(total)}). Créditos usados: 0.`);
    verifyManifest();
    return;
  }

  let voiceName = previous?.voice?.id === voiceId ? previous.voice.name : voiceId;
  try {
    const voice = await (await call(`/v1/voices/${encodeURIComponent(voiceId)}`)).json();
    voiceName = voice.name ?? voiceName;
  } catch {
    // Sin permiso para leer la voz: se guarda solo su identificador.
  }
  const before = await usedCharacters();
  mkdirSync(PACK_DIR, { recursive: true });
  console.log(`Voz: ${voiceName} · modelo ${MODEL} · formato ${FORMAT}`);
  console.log(`Por generar: ${pending.length} de ${CLIP_IDS.length} clips.`);

  let headerCost = 0;
  let sentCharacters = 0;
  let failure = null;
  const queue = [...pending];
  const worker = async () => {
    while (queue.length > 0 && !failure) {
      const id = queue.shift();
      try {
        const { audio, cost } = await synthesize(voiceId, CLIP_TEXTS[id], contextFor(id));
        const file = clipFileName(id, extension);
        writeFileSync(path.join(PACK_DIR, file), audio);
        dropOldFile(PACK_DIR, kept[id]?.file, file);
        clips[id] = { file, text: CLIP_TEXTS[id], bytes: audio.length };
        headerCost += cost ?? 0;
        sentCharacters += CLIP_TEXTS[id].length;
        console.log(`  ✓ ${id.padEnd(22)} ${kb(audio.length)}`);
      } catch (error) {
        failure = error;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  // Lo que sí se generó queda anotado: la siguiente corrida solo hace lo que falte.
  const ordered = Object.fromEntries(CLIP_IDS.filter((id) => clips[id]).map((id) => [id, clips[id]]));
  const totalBytes = Object.values(ordered).reduce((sum, clip) => sum + clip.bytes, 0);
  const manifest = {
    version: 1,
    voice: { id: voiceId, name: voiceName },
    model: MODEL,
    format: FORMAT,
    generatedAt: new Date().toISOString(),
    totalBytes,
    clips: ordered,
  };
  writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);

  const after = await usedCharacters();
  const made = pending.length - queue.length - (failure ? 1 : 0);
  console.log("");
  console.log(`Clips listos: ${Object.keys(ordered).length} de ${CLIP_IDS.length} (${made} nuevos).`);
  console.log(
    `Peso total: ${kb(totalBytes)} (${(totalBytes / 1_000_000).toFixed(2)} MB; meta: menos de 1.5 MB)` +
      (totalBytes > SIZE_GOAL_BYTES ? " — SE PASA DE LA META" : ""),
  );
  console.log(`Caracteres enviados en esta corrida: ${sentCharacters}`);
  if (headerCost > 0) console.log(`Créditos usados según ElevenLabs (por clip): ${headerCost}`);
  if (before && after) {
    console.log(`Créditos usados según la cuenta: ${after.used - before.used} (van ${after.used} de ${after.limit})`);
  }
  if (failure) throw failure;
  verifyManifest();
  console.log(`Manifiesto: ${path.relative(WEB_DIR, MANIFEST_FILE)}`);
  console.log("Escucha «Probar la bocina» en Ajustes. Si un clip suena raro: npm run voz -- --rehacer <clip>");
}

async function main(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const redoAt = argv.indexOf("--rehacer");
  const redo = new Set(redoAt >= 0 ? (argv[redoAt + 1] ?? "").split(",").filter(Boolean) : []);
  for (const id of redo) {
    if (!(id in CLIP_TEXTS)) throw new Error(`No existe el clip «${id}». Mira la lista con «npm run voz -- --plan».`);
  }
  extensionFor(FORMAT);
  if (flags.has("--plan")) return plan();
  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  apiKey();
  if (flags.has("--voces") || !voiceId) return showVoices();
  return generate(voiceId, { force: flags.has("--forzar"), redo });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
