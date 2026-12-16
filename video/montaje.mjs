// Montaje del video de entrega con ffmpeg.
//
//   node video/montaje.mjs cuadros     seis cuadros de muestra (uno por escena clave), en salida/cuadros/
//   node video/montaje.mjs             render completo: salida/fiado-video.mp4, .srt, capítulos y tiempos
//   node video/montaje.mjs --borrador  igual, aunque falten audios o tomas (para probar el montaje)
//
// Lienzo de 1920 × 1080 con fondo blanco, el teléfono al centro con un marco
// simple y el título de la escena a un lado. Cada escena dura lo que su
// narración: si la toma es más corta se congela el último cuadro; si es más
// larga se acelera hasta 1.5x y, si aún sobra, se recorta. Subtítulos quemados
// y además un .srt. La narración se normaliza a -16 LUFS. Sin música.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LOGO_SVG, abrirEstudio } from "./lib/graficos.mjs";
import { AUDIOS, GRAFICOS, LIENZO, MARCA, SALIDA, SITIO, TELEFONO, TOMAS, TRABAJO, VIDEO, VOZ_BOCINA } from "./lib/rutas.mjs";

const BORRADOR = process.argv.includes("--borrador");
const SOLO_CUADROS = process.argv.includes("cuadros");

/** Dónde va la pantalla del teléfono en el lienzo. */
const PANTALLA = { x: (LIENZO.width - TELEFONO.width) / 2, y: 36, ...{ width: TELEFONO.width, height: TELEFONO.height } };
const FRANJA = { y: 892, alto: 188 }; // la franja de los subtítulos, bajo el teléfono
const ENTRADA = 0.2; // silencio antes de la voz en cada escena
const SALIDA_VOZ = 0.4; // y después
const ACELERA_MAX = 1.5;
/** La escena 4 conserva esto después de que aparece el código y antes de «Pagado». */
const TRAS_CODIGO = 2.0;
const ANTES_DE_PAGADO = 0.8;
const TEXTO_RECORTE = "Pago real desde la app del banco · se recortó la espera";
/** «Recibiste un centavo», con los clips de la bocina (mismo orden que web/src/lib/voz.ts). */
const CLIPS_BOCINA = ["recibiste", "n-1", "centavo"];
const LARGO_BOCINA = (() => {
  const manifiesto = JSON.parse(readFileSync(path.join(VOZ_BOCINA, "manifest.json"), "utf8"));
  return CLIPS_BOCINA.reduce((suma, clip) => suma + duracion(path.join(VOZ_BOCINA, manifiesto.clips[clip].file)), 0);
})();
/** Grabación opcional del celular pagando: si existe, va en una ventana pequeña en la escena 4. */
const CELULAR = path.join(SALIDA, "pago-celular.mp4");

function ffmpeg(args, opciones = {}) {
  const resultado = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", maxBuffer: 1 << 26, ...opciones });
  if (resultado.status !== 0) throw new Error(`ffmpeg falló:\n${resultado.stderr}`);
  return resultado;
}

function duracion(archivo) {
  const resultado = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", archivo], { encoding: "utf8" });
  const segundos = Number(resultado.stdout.trim());
  if (!Number.isFinite(segundos)) throw new Error(`No se pudo medir ${archivo}`);
  return segundos;
}

const leer = (archivo) => JSON.parse(readFileSync(archivo, "utf8"));
const reloj = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const sinHtml = (texto) => texto.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

// --- Subtítulos ---------------------------------------------------------------------

const MAX_RENGLON = 42;

/** Parte la narración en trozos de a lo más dos renglones, en pausas naturales. */
function trozos(texto) {
  const palabras = texto.trim().split(/\s+/);
  const salida = [];
  let actual = [];
  const largo = (lista) => lista.join(" ").length;
  for (const palabra of palabras) {
    if (actual.length && largo([...actual, palabra]) > MAX_RENGLON * 2) {
      // Se corta en la última pausa (coma, punto) si queda razonable; si no, aquí.
      let corte = actual.length;
      for (let i = actual.length - 1; i >= 1; i -= 1) {
        if (/[.,;:!?…]$/.test(actual[i - 1]) && largo(actual.slice(0, i)) >= MAX_RENGLON) {
          corte = i;
          break;
        }
      }
      salida.push(actual.slice(0, corte).join(" "));
      actual = actual.slice(corte);
    }
    actual.push(palabra);
    if (/[.!?…]$/.test(palabra) && largo(actual) >= MAX_RENGLON * 0.9) {
      salida.push(actual.join(" "));
      actual = [];
    }
  }
  if (actual.length) salida.push(actual.join(" "));
  return salida;
}

/** Dos renglones parejos. */
function renglones(texto) {
  if (texto.length <= MAX_RENGLON) return [texto];
  const palabras = texto.split(" ");
  let mejor = 1;
  let diferencia = Infinity;
  for (let i = 1; i < palabras.length; i += 1) {
    const d = Math.abs(palabras.slice(0, i).join(" ").length - palabras.slice(i).join(" ").length);
    if (d < diferencia) {
      diferencia = d;
      mejor = i;
    }
  }
  return [palabras.slice(0, mejor).join(" "), palabras.slice(mejor).join(" ")];
}

/** Las entradas de subtítulo de una escena, con tiempos dentro del audio. */
function entradas(texto, letras, segundos) {
  const partes = trozos(texto);
  const limpio = partes.join(" ");
  const inicioDe = (posicion) => {
    if (letras?.characters?.length) {
      // La alineación es letra por letra del texto original.
      const indice = Math.min(letras.characters.length - 1, Math.round((posicion / limpio.length) * letras.characters.length));
      return letras.character_start_times_seconds[indice];
    }
    return (posicion / limpio.length) * segundos;
  };
  let posicion = 0;
  const lista = partes.map((parte) => {
    const entrada = { texto: parte, desde: inicioDe(posicion) };
    posicion += parte.length + 1;
    return entrada;
  });
  lista.forEach((entrada, i) => {
    entrada.hasta = i + 1 < lista.length ? lista[i + 1].desde - 0.04 : segundos + 0.25;
  });
  return lista;
}

// --- Plan ---------------------------------------------------------------------------

const guion = leer(path.join(VIDEO, "guion.json"));
const marcas = existsSync(path.join(TOMAS, "marcas.json")) ? leer(path.join(TOMAS, "marcas.json")) : {};
for (const carpeta of [GRAFICOS, TRABAJO]) mkdirSync(carpeta, { recursive: true });

function planear() {
  let reloj0 = 0;
  const plan = [];
  for (const escena of guion.escenas) {
    const audio = path.join(AUDIOS, `${escena.id}.mp3`);
    const toma = path.join(TOMAS, `${escena.toma ?? escena.id}.mp4`);
    // Después de «Pagado» primero habla la bocina; la narración espera a que termine.
    const entrada = ENTRADA + (escena.tramo === "despues" ? LARGO_BOCINA + 0.35 : 0);
    const p = { ...escena, inicio: reloj0, subtitulos: [], entrada };
    if (escena.tipo === "toma") {
      if (!existsSync(toma)) {
        if (!BORRADOR) throw new Error(`Falta la toma ${escena.toma ?? escena.id}. Grábala con: node video/tomas.mjs ${Number((escena.toma ?? escena.id).slice(-2))}`);
        continue;
      }
      p.toma = toma;
      p.largoToma = duracion(toma);
    }
    if (escena.narracion?.trim()) {
      if (existsSync(audio)) {
        p.audio = audio;
        p.largoAudio = duracion(audio);
        const letras = existsSync(audio.replace(/\.mp3$/, ".json")) ? leer(audio.replace(/\.mp3$/, ".json")).letras : null;
        p.subtitulos = entradas(escena.narracion, letras, p.largoAudio).map((e) => ({
          ...e,
          desde: e.desde + entrada,
          hasta: e.hasta + entrada,
        }));
        p.segundos = Math.max(escena.segundos ?? 0, p.largoAudio + entrada + SALIDA_VOZ);
      } else if (BORRADOR) {
        p.segundos = Math.max(2, escena.narracion.length / 15) + entrada + SALIDA_VOZ;
        p.subtitulos = entradas(escena.narracion, null, p.segundos - entrada - SALIDA_VOZ).map((e) => ({
          ...e,
          desde: e.desde + entrada,
          hasta: e.hasta + entrada,
        }));
      } else {
        throw new Error(`Falta el audio de ${escena.id}. Genera la narración con: node video/voz.mjs narrar`);
      }
    } else if (escena.segundos) {
      p.segundos = escena.segundos;
    } else if (BORRADOR) {
      p.segundos = Math.min(12, p.largoToma ?? 6);
    } else {
      throw new Error(`${escena.id} no tiene narración ni duración en guion.json.`);
    }
    // Cuadros enteros: la suma de las escenas es la duración exacta del video.
    p.cuadros = Math.round(p.segundos * LIENZO.fps);
    p.segundos = p.cuadros / LIENZO.fps;
    p.subtitulos.forEach((s) => {
      s.hasta = Math.min(s.hasta, p.segundos);
    });
    if (p.toma) Object.assign(p, ajustarToma(p));
    plan.push(p);
    reloj0 += p.segundos;
  }
  return plan;
}

/**
 * Cómo se acomoda la toma en la duración de la escena: qué tramos de la toma
 * entran, a qué velocidad y cuánto se congela o se recorta al final.
 */
function ajustarToma(p) {
  const m = marcas[p.toma ? path.basename(p.toma, ".mp4") : p.id] ?? {};
  let tramos = [[0, p.largoToma]];
  const ajuste = {};
  if (p.tramo && (m.codigo == null || m.pagado == null)) throw new Error(`${p.id}: la toma no tiene las marcas del código y de «Pagado».`);
  if (p.tramo === "antes") {
    // Se quita la espera entre el código y «Pagado»; el tramo termina justo antes de «Pagado».
    const hasta = m.codigo + TRAS_CODIGO;
    tramos = [[0, hasta], [Math.max(hasta, m.pagado - ANTES_DE_PAGADO), m.pagado - 0.1]];
    ajuste.avisoDesde = hasta;
  } else if (p.tramo === "despues") {
    tramos = [[m.pagado - 0.1, p.largoToma]];
    ajuste.pagadoFuente = 0.1;
  }
  const largo = tramos.reduce((suma, [desde, hasta]) => suma + (hasta - desde), 0);
  const velocidad = largo > p.segundos ? Math.min(ACELERA_MAX, largo / p.segundos) : 1;
  const visible = largo / velocidad;
  Object.assign(ajuste, { tramos, velocidad, congela: Math.max(0, p.segundos - visible), recorta: Math.max(0, visible - p.segundos) });
  if (ajuste.avisoDesde != null) ajuste.aviso = [Math.max(0, ajuste.avisoDesde / velocidad - 0.4), p.segundos];
  if (ajuste.pagadoFuente != null) {
    ajuste.pagadoEn = ajuste.pagadoFuente / velocidad;
    ajuste.aviso = [0, 3.2];
  }
  if (p.tramo && ajuste.recorta > 0.05) console.warn(`Aviso: a ${p.id} se le recortan ${ajuste.recorta.toFixed(1)} s del final.`);
  return ajuste;
}

// --- Gráficos -----------------------------------------------------------------------

async function graficos(plan) {
  const estudio = await abrirEstudio();
  const ancho = PANTALLA.x - 220;
  try {
    const lienzo = `body{background:${MARCA.blanco}}`;
    await estudio.foto(
      "portada",
      `<main><div class="logo">${LOGO_SVG}</div><p>La libreta de fiado de la tienda, con cobro CoDi</p></main>`,
      { estilo: `${lienzo} main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px}
        .logo svg{width:780px;height:auto} p{font-size:46px;font-weight:800;color:#6f625a}` },
    );
    await estudio.foto(
      "cierre",
      `<main><div class="logo">${LOGO_SVG}</div><p class="url">${SITIO.replace(/^https?:\/\//, "")}</p><p>Hackatón México 2026</p></main>`,
      { estilo: `${lienzo} main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px}
        .logo svg{width:520px;height:auto} .url{font-size:62px;font-weight:900;color:${MARCA.paprika}} p{font-size:38px;font-weight:800;color:#6f625a}` },
    );
    // El marco tapa las esquinas de la toma: va encima de ella.
    const r = 46;
    const b = 12;
    await estudio.foto(
      "marco",
      `<svg xmlns="http://www.w3.org/2000/svg" width="${LIENZO.width}" height="${LIENZO.height}">
         <path fill-rule="evenodd" fill="${MARCA.blanco}" d="M${PANTALLA.x - 2} ${PANTALLA.y - 2}h${PANTALLA.width + 4}v${PANTALLA.height + 4}h-${PANTALLA.width + 4}z
           M${PANTALLA.x + r} ${PANTALLA.y}a${r} ${r} 0 0 0 -${r} ${r}v${PANTALLA.height - 2 * r}a${r} ${r} 0 0 0 ${r} ${r}h${PANTALLA.width - 2 * r}a${r} ${r} 0 0 0 ${r} -${r}v-${PANTALLA.height - 2 * r}a${r} ${r} 0 0 0 -${r} -${r}z"/>
         <rect x="${PANTALLA.x - b / 2}" y="${PANTALLA.y - b / 2}" width="${PANTALLA.width + b}" height="${PANTALLA.height + b}" rx="${r + b / 2}" fill="none" stroke="${MARCA.tinta}" stroke-width="${b}"/>
       </svg>`,
      { transparente: true },
    );
    await estudio.foto(
      "recorte",
      `<p>${sinHtml(TEXTO_RECORTE)}</p>`,
      { transparente: true, estilo: `p{position:absolute;left:${PANTALLA.x + PANTALLA.width + 70}px;top:400px;width:${ancho}px;font-size:36px;font-weight:900;
        line-height:1.25;color:${MARCA.blanco};background:${MARCA.paprika};padding:22px 28px;border-radius:22px}` },
    );
    for (const p of plan) {
      if (p.tipo === "toma") {
        const numero = plan.filter((otra) => otra.tipo === "toma" && otra.tramo !== "despues").indexOf(plan.find((otra) => otra.toma === p.toma)) + 1;
        await estudio.foto(
          `fondo-${p.id}`,
          `<aside><div class="logo">${LOGO_SVG}</div><p class="n">${String(numero).padStart(2, "0")}</p><h1>${sinHtml(p.titulo)}</h1></aside>`,
          { estilo: `${lienzo} aside{position:absolute;left:110px;top:0;width:${ancho}px;height:${FRANJA.y}px;display:flex;flex-direction:column;justify-content:center;gap:18px}
            .logo svg{width:190px;height:auto;margin-bottom:26px} .n{font-size:34px;font-weight:900;color:${MARCA.paprika};letter-spacing:2px}
            h1{font-size:60px;font-weight:900;line-height:1.1;letter-spacing:-.5px;text-wrap:balance;padding-left:24px;border-left:10px solid ${MARCA.paprika}}` },
        );
      }
      for (const [i, sub] of p.subtitulos.entries()) {
        sub.png = await estudio.foto(
          `sub-${p.id}-${String(i + 1).padStart(2, "0")}`,
          `<p>${renglones(sub.texto).map(sinHtml).join("<br>")}</p>`,
          {
            transparente: true,
            recorte: { x: 0, y: FRANJA.y, width: LIENZO.width, height: FRANJA.alto },
            // Blanco con borde: se lee igual sobre el fondo blanco que sobre una imagen.
            estilo: `p{position:absolute;left:0;right:0;top:${FRANJA.y}px;height:${FRANJA.alto}px;display:flex;align-items:center;justify-content:center;
              text-align:center;font-size:46px;font-weight:900;line-height:1.24;color:#fff;-webkit-text-stroke:7px ${MARCA.tinta};paint-order:stroke fill;
              text-shadow:0 3px 0 rgba(0,0,0,.25)}`,
          },
        );
      }
    }
  } finally {
    await estudio.cerrar();
  }
}

// --- Video por escena ---------------------------------------------------------------

const CODEC = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(LIENZO.fps), "-an"];
const g = (nombre) => path.join(GRAFICOS, `${nombre}.png`);

function renderEscena(p) {
  const salida = path.join(TRABAJO, `${p.id}.mp4`);
  const entradasFf = [];
  const filtros = [];
  const imagen = (archivo) => {
    entradasFf.push("-loop", "1", "-framerate", String(LIENZO.fps), "-t", String(p.segundos), "-i", archivo);
    return entradasFf.filter((x) => x === "-i").length - 1;
  };
  let base;
  if (p.tipo === "toma") {
    const fondo = imagen(g(`fondo-${p.id}`));
    entradasFf.push("-i", p.toma);
    const toma = entradasFf.filter((x) => x === "-i").length - 1;
    let fuente = `[${toma}:v]`;
    if (p.tramos.length > 1 || p.tramos[0][0] > 0) {
      filtros.push(`[${toma}:v]split=${p.tramos.length}${p.tramos.map((_, i) => `[t${i}]`).join("")}`);
      p.tramos.forEach(([desde, hasta], i) => {
        filtros.push(`[t${i}]trim=start=${desde.toFixed(3)}:end=${hasta.toFixed(3)},setpts=PTS-STARTPTS[u${i}]`);
      });
      filtros.push(`${p.tramos.map((_, i) => `[u${i}]`).join("")}concat=n=${p.tramos.length}:v=1[unida]`);
      fuente = "[unida]";
    }
    filtros.push(
      `${fuente}setpts=PTS/${p.velocidad.toFixed(5)},fps=${LIENZO.fps},scale=${PANTALLA.width}:${PANTALLA.height}:flags=lanczos,` +
        `tpad=stop_mode=clone:stop_duration=${(p.congela + 1).toFixed(3)},trim=duration=${p.segundos.toFixed(3)},setpts=PTS-STARTPTS[toma]`,
      `[${fondo}:v][toma]overlay=${PANTALLA.x}:${PANTALLA.y}[conToma]`,
    );
    const marco = imagen(g("marco"));
    filtros.push(`[conToma][${marco}:v]overlay=0:0[v0]`);
    base = "v0";
    if (p.aviso) {
      const aviso = imagen(g("recorte"));
      filtros.push(`[${base}][${aviso}:v]overlay=0:0:enable='between(t,${p.aviso[0].toFixed(2)},${p.aviso[1].toFixed(2)})'[v1]`);
      base = "v1";
    }
    if (p.tramo === "antes" && existsSync(CELULAR)) {
      entradasFf.push("-i", CELULAR);
      const celular = entradasFf.filter((x) => x === "-i").length - 1;
      // La ventana del celular termina con el tramo: se ve el final del pago en el banco.
      const largo = Math.min(duracion(CELULAR), p.segundos - p.aviso[0]);
      const empieza = p.segundos - largo;
      filtros.push(
        `[${celular}:v]trim=start=${Math.max(0, duracion(CELULAR) - largo).toFixed(2)},setpts=PTS-STARTPTS+${empieza.toFixed(2)}/TB,scale=-2:330,` +
          `pad=iw+12:ih+12:6:6:color=0x261c17[cel]`,
        `[${base}][cel]overlay=${PANTALLA.x + PANTALLA.width + 70}:40:enable='gte(t,${empieza.toFixed(2)})':eof_action=pass[v2]`,
      );
      base = "v2";
    }
  } else {
    const fondo = imagen(g(p.tipo === "imagen" ? p.id : p.tipo));
    filtros.push(`[${fondo}:v]null[v0]`);
    base = "v0";
  }
  p.subtitulos.forEach((sub, i) => {
    const n = imagen(sub.png);
    filtros.push(`[${base}][${n}:v]overlay=0:${FRANJA.y}:enable='between(t,${sub.desde.toFixed(2)},${sub.hasta.toFixed(2)})'[s${i}]`);
    base = `s${i}`;
  });
  ffmpeg([...entradasFf, "-filter_complex", filtros.join(";"), "-map", `[${base}]`, "-frames:v", String(p.cuadros), ...CODEC, salida]);
  return salida;
}

// --- Audio --------------------------------------------------------------------------

function audio(plan, total) {
  const salida = path.join(TRABAJO, "audio.m4a");
  const conVoz = plan.filter((p) => p.audio);
  const silencio = ["-f", "lavfi", "-t", total.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo"];
  let voz = null;
  if (conVoz.length) {
    const cruda = path.join(TRABAJO, "narracion.wav");
    const filtros = conVoz.map(
      (p, i) => `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round((p.inicio + p.entrada) * 1000)}:all=1[n${i}]`,
    );
    filtros.push(`[0:a]${conVoz.map((_, i) => `[n${i}]`).join("")}amix=inputs=${conVoz.length + 1}:normalize=0:duration=first[m]`);
    ffmpeg([...silencio, ...conVoz.flatMap((p) => ["-i", p.audio]), "-filter_complex", filtros.join(";"), "-map", "[m]", "-c:a", "pcm_s24le", cruda]);
    // Dos pasadas: se mide y luego se lleva a -16 LUFS sin bombear el volumen.
    const meta = "loudnorm=I=-16:TP=-1.5:LRA=11";
    const medida = spawnSync("ffmpeg", ["-hide_banner", "-i", cruda, "-af", `${meta}:print_format=json`, "-f", "null", "-"], { encoding: "utf8" });
    const m = JSON.parse(/\{[^{}]*"input_i"[^{}]*\}/.exec(medida.stderr)[0]);
    voz = path.join(TRABAJO, "narracion-16lufs.wav");
    ffmpeg(["-i", cruda, "-af",
      `${meta}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`,
      "-c:a", "pcm_s24le", voz]);
  }
  const pago = plan.find((p) => p.pagadoEn != null);
  const entradasFf = [...silencio];
  const filtros = [];
  const pistas = ["[0:a]"];
  if (voz) {
    entradasFf.push("-i", voz);
    pistas.push("[1:a]");
  }
  if (pago) {
    // La bocina suena en el cuadro en que aparece «Pagado».
    const manifiesto = leer(path.join(VOZ_BOCINA, "manifest.json"));
    const primero = entradasFf.filter((x) => x === "-i").length;
    for (const clip of CLIPS_BOCINA) entradasFf.push("-i", path.join(VOZ_BOCINA, manifiesto.clips[clip].file));
    const partes = CLIPS_BOCINA.map((_, i) => `[${primero + i}:a]aresample=48000,aformat=channel_layouts=stereo[c${i}]`);
    filtros.push(
      ...partes,
      `${CLIPS_BOCINA.map((_, i) => `[c${i}]`).join("")}concat=n=${CLIPS_BOCINA.length}:v=0:a=1,adelay=${Math.round((pago.inicio + pago.pagadoEn) * 1000)}:all=1[bocina]`,
    );
    pistas.push("[bocina]");
  }
  filtros.push(`${pistas.join("")}amix=inputs=${pistas.length}:normalize=0:duration=first,alimiter=limit=0.89[a]`);
  ffmpeg([...entradasFf, "-filter_complex", filtros.join(";"), "-map", "[a]", "-t", total.toFixed(3), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", salida]);
  return salida;
}

// --- Entregables --------------------------------------------------------------------

function srt(plan) {
  const hora = (s) => {
    const ms = Math.round(s * 1000);
    const p = (n, l = 2) => String(n).padStart(l, "0");
    return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  let n = 0;
  return plan
    .flatMap((p) => p.subtitulos.map((s) => `${(n += 1)}\n${hora(p.inicio + s.desde)} --> ${hora(p.inicio + s.hasta)}\n${renglones(s.texto).join("\n")}\n`))
    .join("\n");
}

/** YouTube pide que el primer capítulo empiece en 0:00 y que cada uno dure al menos 10 s. */
function capitulos(plan, total) {
  const lista = [];
  for (const p of plan) {
    if (p.tipo === "portada" || p.tipo === "cierre" || p.tramo === "despues") continue;
    lista.push({ inicio: lista.length ? p.inicio : 0, titulo: p.titulo });
  }
  for (let i = lista.length - 1; i >= 1; i -= 1) {
    const fin = i + 1 < lista.length ? lista[i + 1].inicio : total;
    if (fin - lista[i].inicio < 10) lista.splice(i, 1);
  }
  return lista.map((c) => `${reloj(c.inicio)} ${c.titulo}`).join("\n");
}

function bloques(plan) {
  return plan
    .filter((p) => p.bloque)
    .map((p) => `${p.bloque}: segundo ${Math.floor(p.inicio)} (${reloj(p.inicio)})`)
    .join("\n");
}

// --- Principal ----------------------------------------------------------------------

const plan = planear();
const total = plan.reduce((suma, p) => suma + p.segundos, 0);
await graficos(plan);

if (SOLO_CUADROS) {
  const carpeta = path.join(SALIDA, "cuadros");
  rmSync(carpeta, { recursive: true, force: true });
  mkdirSync(carpeta, { recursive: true });
  // Uno por escena clave: libreta, «Pagado», comprobante válido, Mi cuenta, mostrador y arquitectura.
  const claves = [
    ["escena-02", (p) => p.segundos * 0.35],
    ["escena-04b", (p) => (p.pagadoEn ?? 0) + 0.8],
    ["escena-05", (p) => p.segundos * 0.6],
    ["escena-07", (p) => p.segundos * 0.5],
    ["escena-10", (p) => p.segundos * 0.9],
    ["arquitectura", (p) => p.segundos * 0.5],
  ];
  for (const [id, cuando] of claves) {
    const p = plan.find((escena) => escena.id === id);
    if (!p) {
      console.log(`Sin cuadro de ${id}: falta su toma.`);
      continue;
    }
    const video = renderEscena(p);
    const archivo = path.join(carpeta, `${id}.png`);
    ffmpeg(["-ss", Math.min(cuando(p), p.segundos - 0.1).toFixed(2), "-i", video, "-frames:v", "1", archivo]);
    console.log(archivo);
  }
} else {
  const lista = path.join(TRABAJO, "escenas.txt");
  writeFileSync(lista, plan.map((p) => `file '${path.basename(renderEscena(p))}'`).join("\n"));
  const pista = audio(plan, total);
  const final = path.join(SALIDA, "fiado-video.mp4");
  ffmpeg(["-f", "concat", "-safe", "0", "-i", lista, "-i", pista, "-map", "0:v", "-map", "1:a", "-c", "copy", "-movflags", "+faststart", final], { cwd: TRABAJO });
  writeFileSync(path.join(SALIDA, "fiado-video.srt"), srt(plan));
  writeFileSync(path.join(SALIDA, "capitulos.txt"), `${capitulos(plan, total)}\n`);
  writeFileSync(path.join(SALIDA, "tiempos-criterios.txt"), `${bloques(plan)}\n`);
  console.log(plan.map((p) => `${reloj(p.inicio).padStart(5)}  ${p.id.padEnd(13)} ${p.segundos.toFixed(2).padStart(6)} s${p.toma ? `  toma ${p.tramos.reduce((x, [a, b]) => x + b - a, 0).toFixed(1)} s ×${p.velocidad.toFixed(2)}${p.congela > 0.05 ? ` congela ${p.congela.toFixed(1)} s` : ""}${p.recorta > 0.05 ? ` recorta ${p.recorta.toFixed(1)} s` : ""}` : ""}`).join("\n"));
  const pago = plan.find((p) => p.pagadoEn != null);
  if (pago) console.log(`«Pagado» y bocina en ${(pago.inicio + pago.pagadoEn).toFixed(2)} s del video.`);
  console.log(`Duración final: ${duracion(final).toFixed(2)} s (${reloj(duracion(final))}) → ${final}`);
  if (duracion(final) > 180) console.warn("AVISO: el video pasa de 3:00.");
}
