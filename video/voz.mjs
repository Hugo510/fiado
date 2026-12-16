// Narración del video con ElevenLabs. La llave se lee igual que en «npm run voz»:
// de ELEVENLABS_API_KEY en la terminal; nunca se escribe, se imprime ni se guarda.
//
//   node video/voz.mjs voces                 lista las voces en español de la cuenta (no gasta créditos)
//   node video/voz.mjs muestras <id> <id>    una muestra de unos 10 s por voz, en salida/audios/muestras/
//   node video/voz.mjs plan                  caracteres del guion (no gasta créditos)
//   node video/voz.mjs narrar [escena…]      un audio por escena del guion, con la voz de guion.json
//
// La voz del narrador tiene que ser distinta a la de la bocina (web/public/voz/fiado).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AUDIOS, REPO, VIDEO, VOZ_BOCINA } from "./lib/rutas.mjs";

const API = "https://api.elevenlabs.io";
const MODELO = process.env.ELEVENLABS_MODEL_ID || "eleven_multilingual_v2";
const FORMATO = process.env.ELEVENLABS_OUTPUT_FORMAT || "mp3_44100_128";
const AJUSTES = { stability: 0.55, similarity_boost: 0.75, style: 0, use_speaker_boost: true };
const MUESTRA = process.env.VOZ_MUESTRA ||
  "Fiado es la libreta de la tienda, con cobro CoDi. La dueña anota lo que fía, cobra con un código y el pago se anota solo. El cliente ve su cuenta desde su celular.";
const GUION = path.join(VIDEO, "guion.json");

/**
 * La llave sale de ELEVENLABS_API_KEY en la terminal o, si no está, de un archivo
 * fuera del repositorio (junto al de las cuentas). Nunca se imprime.
 */
function llave() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY;
  const archivo = process.env.FIADO_ELEVENLABS ?? path.resolve(REPO, "..", "fiado-secretos", "elevenlabs.env");
  if (existsSync(archivo)) {
    const match = /^\s*ELEVENLABS_API_KEY\s*=\s*"?([^"\s]+)"?\s*$/m.exec(readFileSync(archivo, "utf8").replace(/^\uFEFF/, ""));
    if (match) return match[1];
  }
  throw new Error("Falta ELEVENLABS_API_KEY en esta terminal (o en el archivo fuera del repositorio).");
}

async function llamar(ruta, init = {}) {
  for (let intento = 0; ; intento += 1) {
    const respuesta = await fetch(`${API}${ruta}`, { ...init, headers: { "xi-api-key": llave(), ...(init.headers ?? {}) } });
    if (respuesta.ok) return respuesta;
    if ((respuesta.status === 429 || respuesta.status >= 500) && intento < 3) {
      await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** intento));
      continue;
    }
    // Del error solo se muestra lo que respondió ElevenLabs: nunca la llave ni las cabeceras.
    let detalle = respuesta.statusText;
    try {
      const cuerpo = await respuesta.json();
      detalle = cuerpo?.detail?.message ?? cuerpo?.detail?.status ?? JSON.stringify(cuerpo?.detail ?? cuerpo);
    } catch {
      // Se queda el texto del estado.
    }
    throw new Error(`ElevenLabs respondió ${respuesta.status} en ${ruta.split("?")[0]}: ${detalle}`);
  }
}

async function creditos() {
  try {
    const cuerpo = await (await llamar("/v1/user/subscription")).json();
    return typeof cuerpo.character_count === "number" ? { usados: cuerpo.character_count, limite: cuerpo.character_limit } : null;
  } catch {
    return null;
  }
}

function vozDeLaBocina() {
  try {
    return JSON.parse(readFileSync(path.join(VOZ_BOCINA, "manifest.json"), "utf8")).voice?.id ?? null;
  } catch {
    return null;
  }
}

async function vocesDeLaCuenta() {
  const voces = [];
  let ficha = "";
  for (let pagina = 0; pagina < 10; pagina += 1) {
    const consulta = new URLSearchParams({ page_size: "100" });
    if (ficha) consulta.set("next_page_token", ficha);
    const cuerpo = await (await llamar(`/v2/voices?${consulta}`)).json();
    voces.push(...(cuerpo.voices ?? []));
    if (!cuerpo.has_more || !cuerpo.next_page_token) break;
    ficha = cuerpo.next_page_token;
  }
  return voces;
}

function describir(voz) {
  const e = voz.labels ?? {};
  const idiomas = (voz.verified_languages ?? []).map((i) => i.locale ?? i.language).filter(Boolean);
  return [voz.name, e.language, e.accent, e.gender, e.age, e.descriptive, e.use_case, idiomas.join("/")].filter(Boolean).join(" · ");
}

function puntos(voz) {
  const texto = JSON.stringify([voz.labels ?? {}, voz.verified_languages ?? [], voz.name, voz.description ?? ""]).toLowerCase();
  let total = 0;
  if (/mexic|es-mx/.test(texto)) total += 4;
  if (/"es"|spanish|español|latin/.test(texto)) total += 2;
  if (/narrat|narrac|documentar|informative|educational/.test(texto)) total += 1;
  return total;
}

/** Audio con la hora de cada letra, para que los subtítulos caigan donde se dice cada frase. */
async function sintetizar(vozId, texto, { antes = "", despues = "" } = {}) {
  const cuerpo = {
    text: texto,
    model_id: MODELO,
    voice_settings: AJUSTES,
    ...(antes ? { previous_text: antes } : {}),
    ...(despues ? { next_text: despues } : {}),
    ...(MODELO !== "eleven_multilingual_v2" ? { language_code: "es" } : {}),
  };
  const respuesta = await llamar(
    `/v1/text-to-speech/${encodeURIComponent(vozId)}/with-timestamps?output_format=${encodeURIComponent(FORMATO)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) },
  );
  const costo = Number(respuesta.headers.get("character-cost"));
  const datos = await respuesta.json();
  return {
    audio: Buffer.from(datos.audio_base64, "base64"),
    letras: datos.alignment ?? null,
    costo: Number.isFinite(costo) && costo > 0 ? costo : null,
  };
}

const leerGuion = () => JSON.parse(readFileSync(GUION, "utf8"));
const habladas = (guion) => guion.escenas.filter((escena) => escena.narracion?.trim());

const [orden, ...resto] = process.argv.slice(2);
if (orden === "plan") {
  const guion = leerGuion();
  let total = 0;
  for (const escena of habladas(guion)) {
    total += escena.narracion.length;
    console.log(`${escena.id.padEnd(13)} ${String(escena.narracion.length).padStart(4)}  ${escena.narracion}`);
  }
  console.log(`Total: ${total} caracteres · modelo ${MODELO} · formato ${FORMATO}`);
} else if (orden === "voces") {
  const bocina = vozDeLaBocina();
  const voces = (await vocesDeLaCuenta())
    .map((voz) => ({ voz, puntos: puntos(voz) }))
    .filter((v) => v.puntos > 0)
    .sort((a, b) => b.puntos - a.puntos);
  for (const { voz, puntos: p } of voces) {
    console.log(`${voz.voice_id}  [${p}]  ${describir(voz)}${voz.voice_id === bocina ? "   ← es la voz de la bocina: no se usa" : ""}`);
  }
  console.log(`${voces.length} voces en español en la cuenta.`);
} else if (orden === "biblioteca") {
  // Voces mexicanas de la biblioteca pública de ElevenLabs (consultar no gasta créditos).
  const consulta = new URLSearchParams({ language: "es", accent: "mexican", page_size: "40", ...(resto[0] ? { search: resto[0] } : {}) });
  const cuerpo = await (await llamar(`/v1/shared-voices?${consulta}`)).json();
  for (const voz of cuerpo.voices ?? []) {
    console.log(
      [voz.voice_id, voz.public_owner_id, voz.name, voz.gender, voz.age, voz.accent, voz.use_case, voz.descriptive, voz.category,
        `usos ${voz.cloned_by_count ?? "?"}`, voz.free_users_allowed ? "libre" : "de paga"].join(" · "),
    );
  }
} else if (orden === "agregar") {
  // Agrega una voz de la biblioteca a la cuenta: node video/voz.mjs agregar <public_owner_id> <voice_id> <nombre>
  const [dueno, id, ...nombre] = resto;
  const respuesta = await llamar(`/v1/voices/add/${encodeURIComponent(dueno)}/${encodeURIComponent(id)}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ new_name: nombre.join(" ") }),
  });
  console.log(JSON.stringify(await respuesta.json()));
} else if (orden === "muestras") {
  const bocina = vozDeLaBocina();
  if (resto.length === 0) throw new Error("Di qué voces: node video/voz.mjs muestras <id> <id>");
  const carpeta = path.join(AUDIOS, "muestras");
  mkdirSync(carpeta, { recursive: true });
  const antes = await creditos();
  let costo = 0;
  for (const id of resto) {
    if (id === bocina) throw new Error("Esa es la voz de la bocina: el narrador tiene que ser otra voz.");
    const muestra = await sintetizar(id, MUESTRA);
    const archivo = path.join(carpeta, `${id}.mp3`);
    writeFileSync(archivo, muestra.audio);
    costo += muestra.costo ?? MUESTRA.length;
    console.log(archivo);
  }
  const despues = await creditos();
  console.log(`Créditos usados en las muestras: ${antes && despues ? despues.usados - antes.usados : costo}`);
} else if (orden === "narrar") {
  const guion = leerGuion();
  if (!guion.voz?.id) throw new Error("guion.json no tiene la voz elegida (voz.id).");
  if (guion.voz.id === vozDeLaBocina()) throw new Error("La voz del guion es la de la bocina: elige otra.");
  mkdirSync(AUDIOS, { recursive: true });
  const todas = habladas(guion);
  const pedidas = resto.length ? todas.filter((escena) => resto.includes(escena.id)) : todas;
  const antes = await creditos();
  let costo = 0;
  for (const escena of pedidas) {
    const lugar = todas.indexOf(escena);
    const audio = await sintetizar(guion.voz.id, escena.narracion, {
      antes: todas[lugar - 1]?.narracion ?? "",
      despues: todas[lugar + 1]?.narracion ?? "",
    });
    writeFileSync(path.join(AUDIOS, `${escena.id}.mp3`), audio.audio);
    writeFileSync(
      path.join(AUDIOS, `${escena.id}.json`),
      `${JSON.stringify({ texto: escena.narracion, voz: guion.voz.id, modelo: MODELO, letras: audio.letras }, null, 1)}\n`,
    );
    costo += audio.costo ?? escena.narracion.length;
    console.log(`${escena.id}: ${audio.costo ?? escena.narracion.length} créditos`);
  }
  const despues = await creditos();
  console.log(`Créditos usados en la narración: ${antes && despues ? despues.usados - antes.usados : costo}`);
  if (despues) console.log(`Cuenta: ${despues.usados} de ${despues.limite} en el periodo.`);
} else {
  console.log("Uso: node video/voz.mjs voces | muestras <id> <id> | plan | narrar [escena…]");
  process.exitCode = existsSync(GUION) ? 1 : 2;
}
