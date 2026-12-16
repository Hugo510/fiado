// Montaje de la versión 2 del video de entrega, armado por la rúbrica del hackatón.
//
//   node video/montaje2.mjs            render completo y ocho cuadros de muestra
//   node video/montaje2.mjs --borrador igual, aunque falten audios (tiempos estimados)
//
// Lee guion-v2.json: cada bloque es un audio y sus planos entran en la frase que
// indican (con la hora de cada letra que devuelve ElevenLabs). Transiciones entre
// planos, zoom suave al elemento clave, letrero animado al entrar a cada criterio,
// etiqueta de quién usa la app, subtítulos en caja y .srt. La narración queda en
// -16 LUFS; la música va muy abajo y se agacha cuando habla la voz.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LOGO_SVG, abrirEstudio } from "./lib/graficos.mjs";
import { AUDIOS, GRAFICOS, LIENZO, MARCA, SALIDA, SITIO, TELEFONO, TOMAS, VIDEO, VOZ_BOCINA } from "./lib/rutas.mjs";

const BORRADOR = process.argv.includes("--borrador");
const FPS = LIENZO.fps;
const XF = 10 / FPS; // transición de 10 cuadros
const AMARILLO = "#ffc93c";
const SUAVE = "#6f625a";
const PANTALLA = { x: (LIENZO.width - TELEFONO.width) / 2, y: 36, width: TELEFONO.width, height: TELEFONO.height };
const FRANJA = { y: 892, alto: 188 };
const ENTRADA = 0.3;
const COLA = 0.45;
const ACELERA_MAX = 2;
const CLIPS_BOCINA = ["recibiste", "n-1", "centavo"];
const BOCINA_TRAS_DING = 0.65;
const V2 = path.join(AUDIOS, "v2");
const TRABAJO = path.join(SALIDA, "trabajo-v2");
const G2 = path.join(GRAFICOS, "v2");
for (const carpeta of [TRABAJO, G2]) mkdirSync(carpeta, { recursive: true });

function ffmpeg(args, opciones = {}) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", maxBuffer: 1 << 26, ...opciones });
  if (r.status !== 0) throw new Error(`ffmpeg falló:\n${r.stderr}\n${args.join(" ").slice(0, 3000)}`);
}
function duracion(archivo) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", archivo], { encoding: "utf8" });
  return Number(r.stdout.trim());
}
const leer = (archivo) => JSON.parse(readFileSync(archivo, "utf8"));
const reloj = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const html = (t) => t.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const cuadros = (s) => Math.max(1, Math.round(s * FPS));

const guion = leer(path.join(VIDEO, "guion-v2.json"));
const marcas = leer(path.join(TOMAS, "marcas.json"));
const manifiesto = leer(path.join(VOZ_BOCINA, "manifest.json"));
const LARGO_BOCINA = CLIPS_BOCINA.reduce((s, c) => s + duracion(path.join(VOZ_BOCINA, manifiesto.clips[c].file)), 0);

// --- Plan ---------------------------------------------------------------------------

/** «pagado-0.1», «fin», 3.5 → segundos de la toma. */
function instante(valor, toma, porOmision) {
  if (valor == null) return porOmision;
  if (typeof valor === "number") return valor;
  const m = /^([a-zA-Z]+)\s*([+-]\s*[\d.]+)?$/.exec(valor);
  const base = marcas[toma]?.[m?.[1]];
  if (base == null) throw new Error(`La toma ${toma} no tiene la marca «${valor}».`);
  return base + Number((m[2] ?? "0").replace(/\s/g, ""));
}

function planear() {
  const planos = [];
  const bloques = [];
  let T = 0;
  for (const bloque of guion.bloques) {
    const audio = path.join(V2, `${bloque.id}.mp3`);
    let largoAudio;
    let letras = null;
    if (existsSync(audio)) {
      largoAudio = duracion(audio);
      letras = leer(audio.replace(/\.mp3$/, ".json")).letras;
    } else if (BORRADOR) {
      largoAudio = bloque.narracion.length / 15;
    } else {
      throw new Error(`Falta el audio del bloque ${bloque.id}: node video/voz2.mjs narrar`);
    }
    const entrada = bloque.bocina ? BOCINA_TRAS_DING + LARGO_BOCINA + 0.35 : ENTRADA;
    const horaDe = (indice) =>
      letras?.character_start_times_seconds?.[Math.min(indice, letras.characters.length - 1)] ?? (indice / bloque.narracion.length) * largoAudio;
    const finDe = (indice) =>
      letras?.character_end_times_seconds?.[Math.min(indice, letras.characters.length - 1)] ?? ((indice + 1) / bloque.narracion.length) * largoAudio;
    const largo = cuadros(entrada + largoAudio + COLA) / FPS;
    // El bloque que sigue a «Pagado» es del mismo criterio: conserva su etiqueta fija.
    const etiqueta = bloque.criterio ? { criterio: bloque.criterio, peso: bloque.peso } : bloque.bocina ? bloques.at(-1)?.etiqueta ?? null : null;
    const b = { ...bloque, etiqueta, inicio: T, largo, entrada, audio: existsSync(audio) ? audio : null, subtitulos: subtitulos(bloque.narracion, horaDe, finDe, entrada, largo) };
    const inicios = bloque.planos.map((plano, i) => {
      if (i === 0) return 0;
      const indice = bloque.narracion.indexOf(plano.frase);
      if (indice < 0) throw new Error(`${bloque.id}: la narración no dice «${plano.frase}».`);
      return cuadros(Math.max(0, horaDe(indice) + entrada - 0.2)) / FPS;
    });
    bloque.planos.forEach((plano, i) => {
      const segundos = (i + 1 < inicios.length ? inicios[i + 1] : largo) - inicios[i];
      const p = { ...plano, bloque: b, primero: i === 0, inicio: T + inicios[i], segundos, n: planos.length };
      if (plano.toma) {
        const archivo = path.join(TOMAS, `${plano.toma}.mp4`);
        const fin = marcas[plano.toma]?.fin ?? duracion(archivo);
        p.archivo = archivo;
        p.desde = instante(plano.desde, plano.toma, 0);
        p.hasta = Math.min(fin, instante(plano.hasta === "fin" ? null : plano.hasta, plano.toma, fin));
        const fuente = p.hasta - p.desde;
        p.velocidad = Math.min(ACELERA_MAX, Math.max(1, fuente / segundos));
        if (plano.zoom) {
          const en = plano.zoom.marca ? (instante(plano.zoom.marca, plano.toma) - p.desde) / p.velocidad - 0.1 : plano.zoom.en;
          p.zoom = { ...plano.zoom, en: Math.max(0, en) };
        }
      }
      planos.push(p);
    });
    bloques.push(b);
    T += largo;
  }
  return { planos, bloques, total: T };
}

/** Trozos de a lo más dos renglones de 32 letras, cortados por frase y nunca a media palabra. */
function subtitulos(texto, horaDe, finDe, entrada, largo) {
  const MAX = 32;
  const palabras = [...texto.matchAll(/\S+/g)].map((m) => ({ texto: m[0], indice: m.index }));
  const trozos = [];
  let lineas = [[]];
  const ancho = (linea) => linea.map((p) => p.texto).join(" ").length;
  const cerrar = () => {
    const todas = lineas.flat();
    if (todas.length) trozos.push({ lineas: lineas.filter((l) => l.length).map((l) => l.map((p) => p.texto).join(" ")), de: todas[0].indice, a: todas.at(-1).indice + todas.at(-1).texto.length - 1 });
    lineas = [[]];
  };
  for (const palabra of palabras) {
    let actual = lineas.at(-1);
    if (actual.length && ancho([...actual, palabra]) > MAX) {
      if (lineas.length === 2) cerrar();
      else lineas.push([]);
      actual = lineas.at(-1);
    }
    actual.push(palabra);
    // Una frase que termina cierra el trozo, si ya tiene cuerpo.
    if (/[.!?…]$/.test(palabra.texto) && ancho(lineas.flat()) >= 18) cerrar();
  }
  cerrar();
  return trozos.map((trozo, i) => {
    const desde = horaDe(trozo.de) + entrada;
    const siguiente = i + 1 < trozos.length ? horaDe(trozos[i + 1].de) + entrada : largo;
    return { lineas: trozo.lineas, desde, hasta: Math.min(siguiente - 0.03, finDe(trozo.a) + entrada + 0.35, largo) };
  });
}

// --- Gráficos -----------------------------------------------------------------------

const png = (nombre) => path.join(G2, `${nombre}.png`);
const clave = (texto) => (texto ?? "nada").normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase().slice(0, 40);
const fondoDe = (p) => `fondo-${clave(p.bloque.etiqueta?.criterio)}-${clave(p.rol)}-${clave(p.nota)}`;

async function graficos({ planos, bloques }) {
  const estudio = await abrirEstudio();
  const foto = async (nombre, cuerpo, opciones) => {
    const archivo = await estudio.foto(nombre, cuerpo, opciones);
    writeFileSync(png(nombre), readFileSync(archivo));
  };
  const lienzo = `body{background:#fff}`;
  const pastilla = (b) =>
    b.etiqueta ? `<p class="criterio${b.etiqueta.criterio.length > 20 ? " largo" : ""}"><span>${html(b.etiqueta.criterio)}</span><b>${html(b.etiqueta.peso)}</b></p>` : "";
  const estiloPastilla = `.criterio{display:inline-flex;align-items:stretch;font-weight:900;border-radius:18px;overflow:hidden;box-shadow:0 6px 0 rgba(163,51,8,.9)}
    .criterio span{background:${MARCA.paprika};color:#fff;padding:14px 22px} .criterio b{background:${AMARILLO};color:${MARCA.tinta};padding:14px 18px;font-weight:900}`;
  const sombra = `<div style="position:absolute;left:${PANTALLA.x - 6}px;top:${PANTALLA.y - 6}px;width:${PANTALLA.width + 12}px;height:${PANTALLA.height + 12}px;border-radius:52px;box-shadow:0 34px 70px rgba(38,28,23,.30),0 8px 18px rgba(38,28,23,.18)"></div>`;
  try {
    const r = 46;
    const b = 12;
    await foto(
      "marco",
      `<svg xmlns="http://www.w3.org/2000/svg" width="${LIENZO.width}" height="${LIENZO.height}">
         <path fill-rule="evenodd" fill="#fff" d="M${PANTALLA.x - 1} ${PANTALLA.y - 1}h${PANTALLA.width + 2}v${PANTALLA.height + 2}h-${PANTALLA.width + 2}z
           M${PANTALLA.x + r} ${PANTALLA.y}a${r} ${r} 0 0 0 -${r} ${r}v${PANTALLA.height - 2 * r}a${r} ${r} 0 0 0 ${r} ${r}h${PANTALLA.width - 2 * r}a${r} ${r} 0 0 0 ${r} -${r}v-${PANTALLA.height - 2 * r}a${r} ${r} 0 0 0 -${r} -${r}z"/>
         <rect x="${PANTALLA.x - b / 2}" y="${PANTALLA.y - b / 2}" width="${PANTALLA.width + b}" height="${PANTALLA.height + b}" rx="${r + b / 2}" fill="none" stroke="${MARCA.tinta}" stroke-width="${b}"/>
       </svg>`,
      { transparente: true },
    );
    const hechos = new Set();
    for (const p of planos.filter((plano) => plano.toma)) {
      const nombre = fondoDe(p);
      if (hechos.has(nombre)) continue;
      hechos.add(nombre);
      await foto(
        nombre,
        `${sombra}<aside><div class="logo">${LOGO_SVG}</div>${pastilla(p.bloque)}
           ${p.rol ? `<div class="rol"><small>Quién usa la app</small><strong>${html(p.rol)}</strong></div>` : ""}</aside>
         ${p.nota ? `<p class="nota">${html(p.nota)}</p>` : ""}`,
        { estilo: `${lienzo}${estiloPastilla}
          aside{position:absolute;left:96px;top:0;width:${PANTALLA.x - 190}px;height:${FRANJA.y}px;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;gap:34px}
          .logo svg{width:210px;height:auto} .criterio{font-size:34px;white-space:nowrap} .criterio.largo{font-size:26px}
          .rol{display:flex;flex-direction:column;gap:4px;padding-left:22px;border-left:10px solid ${AMARILLO}}
          .rol small{font-size:24px;font-weight:800;color:${SUAVE}} .rol strong{font-size:54px;font-weight:900;line-height:1.08}
          .nota{position:absolute;left:${PANTALLA.x + PANTALLA.width + 64}px;top:${FRANJA.y - 190}px;max-width:560px;font-size:25px;font-weight:800;color:${MARCA.tinta};
            background:#fff1c9;border-radius:14px;padding:12px 18px;font-family:Consolas,'Cascadia Mono',monospace}` },
      );
    }
    await foto(
      "recorte",
      `<p>Pago real desde la app del banco · se recortó la espera</p>`,
      { transparente: true, estilo: `p{position:absolute;left:${PANTALLA.x + PANTALLA.width + 64}px;top:330px;width:500px;font-size:33px;font-weight:900;line-height:1.25;color:#fff;background:${MARCA.paprika};padding:20px 26px;border-radius:22px}` },
    );
    for (const b of bloques.filter((bloque) => bloque.criterio)) {
      await foto(
        `letrero-${b.id}`,
        `<div class="letrero"><small>Criterio</small><span>${html(b.criterio)}</span><b>${html(b.peso)}</b></div>`,
        { transparente: true, recorte: { x: 0, y: 40, width: 760, height: 190 },
          estilo: `.letrero{position:absolute;left:0;top:56px;display:flex;align-items:center;gap:20px;background:${MARCA.paprika};color:#fff;padding:22px 30px 22px 96px;border-radius:0 34px 34px 0;
            box-shadow:0 10px 0 rgba(163,51,8,.95),0 26px 40px rgba(38,28,23,.25);max-width:740px}
            small{font-size:22px;font-weight:800;opacity:.85;text-transform:uppercase;letter-spacing:2px;writing-mode:vertical-rl;transform:rotate(180deg)}
            span{font-size:44px;font-weight:900;line-height:1.05} b{font-size:44px;font-weight:900;background:${AMARILLO};color:${MARCA.tinta};padding:8px 16px;border-radius:16px;white-space:nowrap}` },
      );
    }
    // El gancho: el cuaderno y la captura contra la app.
    const cuadroApp = path.join(TRABAJO, "app.png");
    ffmpeg(["-ss", "1.5", "-i", path.join(TOMAS, "escena-02.mp4"), "-frames:v", "1", cuadroApp]);
    const app64 = readFileSync(cuadroApp).toString("base64");
    await foto(
      "gancho",
      `<main><section class="antes"><h2>Hoy</h2>
          <div class="cuaderno"><p>Chela — refrescos <s>$85</s> $95</p><p>Beto — abarrotes ¿$280?</p><p>Tona — huevo $60 <i>¿ya pagó?</i></p><p>Lalo — $450 ¡¡debe!!</p></div>
          <div class="captura"><small>Captura de pantalla</small><strong>Transferencia enviada</strong><span>$350.00</span><em>¿es real?</em></div>
        </section>
        <div class="vs">→</div>
        <section class="despues"><h2>Con Fiado</h2><div class="tel"><img src="data:image/png;base64,${app64}"></div></section></main>`,
      { estilo: `${lienzo} main{height:${FRANJA.y}px;display:flex;align-items:center;justify-content:center;gap:110px;padding-top:20px;zoom:1.12}
        h2{font-size:44px;font-weight:900;margin-bottom:26px} .despues h2{color:${MARCA.paprika}}
        .antes{position:relative;width:640px}
        .cuaderno{width:560px;padding:34px 30px 34px 70px;background:repeating-linear-gradient(#fffdf5,#fffdf5 51px,#b9cfe6 52px,#b9cfe6 54px);border-left:6px double #e59a9a;
          box-shadow:0 20px 44px rgba(38,28,23,.25);transform:rotate(-3deg);font-family:'Segoe Script','Ink Free','Comic Sans MS',cursive;font-size:31px;line-height:54px;color:#23307a}
        .cuaderno i{color:#b3261e;font-style:normal} .cuaderno s{opacity:.6}
        .captura{position:absolute;right:-40px;bottom:-70px;width:300px;background:#fff;border-radius:20px;padding:20px 22px;display:flex;flex-direction:column;gap:6px;
          box-shadow:0 18px 40px rgba(38,28,23,.3);transform:rotate(5deg);border:3px solid #e7e1dc}
        .captura small{font-size:18px;color:${SUAVE}} .captura strong{font-size:24px} .captura span{font-size:44px;font-weight:900}
        .captura em{align-self:flex-end;font-style:normal;font-weight:900;font-size:26px;color:#fff;background:#b3261e;padding:4px 12px;border-radius:10px;transform:rotate(-6deg)}
        .vs{font-size:110px;font-weight:900;color:${AMARILLO};-webkit-text-stroke:3px ${MARCA.tinta}}
        .tel{width:330px;border:11px solid ${MARCA.tinta};border-radius:44px;overflow:hidden;box-shadow:0 30px 60px rgba(38,28,23,.3)} .tel img{display:block;width:100%}` },
    );
    await foto(
      "pruebas",
      `<main><section><h1>Pruebas en verde</h1><p class="grande"><b>8/8</b><span>pasos de la prueba de humo<br>en producción, con pagos reales de $0.01</span></p>
          <ul>${["Inicio, entrar y libreta", "Cliente nuevo y nota de $0.01", "Cobro con código y aviso de pey", "Comprobante válido sin sesión", "Pago desde Mi cuenta", "Límite de crédito", "Empleado con permisos reducidos", "Corte, En la calle, Por revisar y mostrador"].map((t) => `<li>✓ ${t}</li>`).join("")}</ul></section>
        <section class="seg"><h1>Seguridad</h1><p><b>Firmas</b>El webhook de pey exige firma</p><p><b>Roles</b>Cada quien ve solo lo suyo</p><p><b>Secretos cifrados</b>Nunca en el código</p></section></main>`,
      { estilo: `${lienzo} main{height:${FRANJA.y}px;display:flex;gap:90px;align-items:center;justify-content:center;padding:30px 110px 0}
        h1{font-size:54px;font-weight:900;color:${MARCA.paprika};margin-bottom:22px} section{flex:1}
        .grande{display:flex;align-items:center;gap:24px;margin-bottom:22px} .grande b{font-size:120px;font-weight:900;color:#1f7a3d;line-height:1} .grande span{font-size:27px;font-weight:800;color:${SUAVE}}
        ul{list-style:none;display:grid;gap:8px;font-size:27px;font-weight:800} li{background:#e6f5ea;color:#145c2c;border-radius:12px;padding:7px 16px}
        .seg p{display:flex;flex-direction:column;font-size:27px;font-weight:700;color:${SUAVE};padding-left:22px;border-left:10px solid ${AMARILLO};margin-bottom:26px} .seg b{font-size:44px;font-weight:900;color:${MARCA.tinta}}` },
    );
    await foto(
      "cierre",
      `<main><div class="logo">${LOGO_SVG}</div><h1>Fiado no presta dinero</h1><p class="url">${SITIO.replace(/^https?:\/\//, "")}</p><p>Hackatón México 2026</p></main>`,
      { estilo: `${lienzo} main{height:${FRANJA.y}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;padding-top:30px}
        .logo svg{width:520px;height:auto} h1{font-size:64px;font-weight:900} .url{font-size:54px;font-weight:900;color:#fff;background:${MARCA.paprika};padding:10px 30px;border-radius:22px}
        p{font-size:34px;font-weight:800;color:${SUAVE}}` },
    );
    writeFileSync(png("arquitectura"), readFileSync(path.join(GRAFICOS, "arquitectura.png")));
    for (const b of bloques) {
      for (const [i, sub] of b.subtitulos.entries()) {
        sub.png = png(`sub-${b.id}-${String(i + 1).padStart(2, "0")}`);
        await foto(
          `sub-${b.id}-${String(i + 1).padStart(2, "0")}`,
          `<p><span>${sub.lineas.map(html).join("<br>")}</span></p>`,
          { transparente: true, recorte: { x: 0, y: FRANJA.y, width: LIENZO.width, height: FRANJA.alto },
            estilo: `p{position:absolute;left:0;right:0;top:${FRANJA.y}px;height:${FRANJA.alto}px;display:flex;align-items:center;justify-content:center}
              span{display:inline-block;text-align:center;font-size:46px;font-weight:800;line-height:1.22;color:#fff;background:rgba(38,28,23,.82);padding:14px 34px 16px;border-radius:22px}` },
        );
      }
    }
  } finally {
    await estudio.cerrar();
  }
}

// --- Planos -------------------------------------------------------------------------

function renderPlano(p, ultimo) {
  const salida = path.join(TRABAJO, `plano-${String(p.n).padStart(2, "0")}.mp4`);
  const largo = p.segundos + (ultimo ? 0 : XF);
  const n = cuadros(largo);
  const comun = ["-frames:v", String(n), "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", "-r", String(FPS), "-an", salida];
  const imagen = (archivo) => ["-loop", "1", "-framerate", String(FPS), "-t", (largo + 1).toFixed(3), "-i", archivo];
  if (p.imagen) {
    // Acercamiento muy lento: la imagen no se queda quieta.
    const filtro = `[0:v]scale=3840:2160:flags=lanczos,zoompan=z='1+0.05*on/${n}':x='iw/2-(iw/zoom/2)':y='ih*0.42-(ih/zoom)*0.42':d=1:s=${LIENZO.width}x${LIENZO.height}:fps=${FPS}[v]`;
    ffmpeg([...imagen(png(p.imagen)), "-filter_complex", filtro, "-map", "[v]", ...comun]);
    return salida;
  }
  const filtros = [];
  let cadena = `[1:v]trim=start=${p.desde.toFixed(3)}:end=${p.hasta.toFixed(3)},setpts=(PTS-STARTPTS)/${p.velocidad.toFixed(5)},fps=${FPS}`;
  if (p.zoom) {
    const { x, y, z, en, dura } = p.zoom;
    const t = `(on/${FPS})`;
    const sube = `min(max((${t}-${en.toFixed(2)})/0.6,0),1)`;
    const baja = `min(max((${(en + dura).toFixed(2)}-${t})/0.6,0),1)`;
    // Suavizado: arranca y frena despacio.
    const suave = (e) => `(${e})*(${e})*(3-2*(${e}))`;
    cadena += `,scale=${PANTALLA.width * 2}:${PANTALLA.height * 2}:flags=lanczos,zoompan=z='1+${(z - 1).toFixed(3)}*${suave(sube)}*${suave(baja)}'` +
      `:x='max(0,min(iw-iw/zoom,${x * 2}-iw/zoom/2))':y='max(0,min(ih-ih/zoom,${y * 2}-ih/zoom/2))':d=1:s=${PANTALLA.width}x${PANTALLA.height}:fps=${FPS}`;
  }
  // Corrección leve: un poco más de contraste y de color, sin ensuciar los blancos.
  cadena += `,eq=contrast=1.05:saturation=1.08,tpad=stop_mode=clone:stop_duration=${(largo + 1).toFixed(2)},trim=duration=${largo.toFixed(3)},setpts=PTS-STARTPTS[toma]`;
  filtros.push(cadena, `[0:v][toma]overlay=${PANTALLA.x}:${PANTALLA.y}[a]`, `[a][2:v]overlay=0:0[b]`);
  const entradas = [...imagen(png(fondoDe(p))), "-i", p.archivo, ...imagen(png("marco"))];
  let base = "b";
  if (p.recorte) {
    entradas.push(...imagen(png("recorte")));
    filtros.push(`[b][3:v]overlay=0:0:enable='lt(t,3.6)'[c]`);
    base = "c";
  }
  ffmpeg([...entradas, "-filter_complex", filtros.join(";"), "-map", `[${base}]`, ...comun]);
  return salida;
}

/** Une los planos con transiciones: disolvencia dentro del bloque y barrido al cambiar de bloque. */
function unir(planos, archivos, total) {
  const salida = path.join(TRABAJO, "base.mp4");
  const filtros = [];
  let previo = "0:v";
  planos.slice(1).forEach((p, i) => {
    const tipo = p.primero ? "smoothleft" : "fade";
    filtros.push(`[${previo}][${i + 1}:v]xfade=transition=${tipo}:duration=${XF.toFixed(4)}:offset=${p.inicio.toFixed(4)}[x${i + 1}]`);
    previo = `x${i + 1}`;
  });
  ffmpeg([...archivos.flatMap((a) => ["-i", a]), "-filter_complex", filtros.join(";"), "-map", `[${previo}]`, "-frames:v", String(cuadros(total)),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", "-r", String(FPS), "-an", salida]);
  return salida;
}

// --- Audio --------------------------------------------------------------------------

function audio({ bloques, total }, pagado) {
  const salida = path.join(TRABAJO, "audio.m4a");
  const silencio = ["-f", "lavfi", "-t", total.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo"];
  const est = "aresample=48000,aformat=channel_layouts=stereo";
  const conVoz = bloques.filter((b) => b.audio);
  let voz = null;
  if (conVoz.length) {
    const cruda = path.join(TRABAJO, "narracion.wav");
    const f = conVoz.map((b, i) => `[${i + 1}:a]${est},adelay=${Math.round((b.inicio + b.entrada) * 1000)}:all=1[n${i}]`);
    f.push(`[0:a]${conVoz.map((_, i) => `[n${i}]`).join("")}amix=inputs=${conVoz.length + 1}:normalize=0:duration=first[m]`);
    ffmpeg([...silencio, ...conVoz.flatMap((b) => ["-i", b.audio]), "-filter_complex", f.join(";"), "-map", "[m]", "-c:a", "pcm_s24le", cruda]);
    const meta = "loudnorm=I=-16:TP=-1.5:LRA=11";
    const medida = spawnSync("ffmpeg", ["-hide_banner", "-i", cruda, "-af", `${meta}:print_format=json`, "-f", "null", "-"], { encoding: "utf8" });
    const m = JSON.parse(/\{[^{}]*"input_i"[^{}]*\}/.exec(medida.stderr)[0]);
    voz = path.join(TRABAJO, "narracion-16lufs.wav");
    ffmpeg(["-i", cruda, "-af", `${meta}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`, "-c:a", "pcm_s24le", voz]);
  }
  const entradas = [...silencio];
  const filtros = [];
  const pistas = ["[0:a]"];
  const agregar = (archivo) => {
    entradas.push("-i", archivo);
    return entradas.filter((x) => x === "-i").length - 1;
  };
  let llave = null;
  if (voz) {
    const i = agregar(voz);
    filtros.push(`[${i}:a]asplit=2[voz][llave]`);
    pistas.push("[voz]");
    llave = "[llave]";
  }
  if (pagado != null) {
    const ding = path.join(V2, "efecto-ding.mp3");
    if (existsSync(ding)) {
      const i = agregar(ding);
      filtros.push(`[${i}:a]${est},volume=-7dB,adelay=${Math.round(pagado * 1000)}:all=1[ding]`);
      pistas.push("[ding]");
    }
    // La bocina entra después del «ding», para que no se tapen.
    const primero = entradas.filter((x) => x === "-i").length;
    for (const clip of CLIPS_BOCINA) entradas.push("-i", path.join(VOZ_BOCINA, manifiesto.clips[clip].file));
    filtros.push(...CLIPS_BOCINA.map((_, k) => `[${primero + k}:a]${est}[c${k}]`));
    filtros.push(`${CLIPS_BOCINA.map((_, k) => `[c${k}]`).join("")}concat=n=${CLIPS_BOCINA.length}:v=0:a=1,volume=3dB,adelay=${Math.round((pagado + BOCINA_TRAS_DING) * 1000)}:all=1[bocina]`);
    pistas.push("[bocina]");
  }
  const paso = path.join(V2, "efecto-transicion.mp3");
  if (existsSync(paso)) {
    bloques.filter((b) => b.criterio || b.id === "cierre").forEach((b, k) => {
      const i = agregar(paso);
      filtros.push(`[${i}:a]${est},volume=-14dB,adelay=${Math.round(Math.max(0, b.inicio - 0.1) * 1000)}:all=1[p${k}]`);
      pistas.push(`[p${k}]`);
    });
  }
  const musica = path.join(V2, "musica.mp3");
  if (existsSync(musica)) {
    // La música se lleva a -28 LUFS y además se agacha cuando habla la voz.
    const i = agregar(musica);
    const fondo = `[${i}:a]${est},aloop=loop=-1:size=2e9,atrim=duration=${total.toFixed(3)},loudnorm=I=-28:TP=-6:LRA=7,aresample=48000,afade=t=in:d=1.2,afade=t=out:st=${(total - 2.5).toFixed(2)}:d=2.5`;
    if (llave) {
      filtros.push(`${fondo}[mus0]`, `[mus0]${llave}sidechaincompress=threshold=0.02:ratio=5:attack=40:release=450[mus]`);
    } else {
      filtros.push(`${fondo}[mus]`);
    }
    pistas.push("[mus]");
  } else if (llave) {
    filtros.push(`${llave}anullsink`);
  }
  filtros.push(`${pistas.join("")}amix=inputs=${pistas.length}:normalize=0:duration=first,alimiter=limit=0.89:level=disabled[a]`);
  ffmpeg([...entradas, "-filter_complex", filtros.join(";"), "-map", "[a]", "-t", total.toFixed(3), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", salida]);
  return salida;
}

// --- Principal ----------------------------------------------------------------------

const plan = planear();
await graficos(plan);
const archivos = plan.planos.map((p, i) => renderPlano(p, i === plan.planos.length - 1));
const base = unir(plan.planos, archivos, plan.total);

// Segunda pasada: letreros animados y subtítulos encima de todo, y el audio.
const entradas = ["-i", base];
const filtros = [];
let previo = "0:v";
let n = 0;
const encima = (archivo, filtro) => {
  entradas.push("-loop", "1", "-framerate", String(FPS), "-t", plan.total.toFixed(3), "-i", archivo);
  n += 1;
  filtros.push(`[${previo}][${n}:v]${filtro}[o${n}]`);
  previo = `o${n}`;
};
for (const b of plan.bloques.filter((bloque) => bloque.criterio)) {
  const t0 = b.inicio + 0.15;
  const dentro = `pow(1-min(max((t-${t0.toFixed(2)})/0.45,0),1),3)`;
  const fuera = `pow(min(max((t-${(t0 + 2.9).toFixed(2)})/0.35,0),1),3)`;
  encima(png(`letrero-${b.id}`), `overlay=x='-820*(${dentro}+${fuera})':y=40:enable='between(t,${t0.toFixed(2)},${(t0 + 3.3).toFixed(2)})'`);
}
for (const b of plan.bloques) {
  for (const s of b.subtitulos) {
    encima(s.png, `overlay=0:${FRANJA.y}:enable='between(t,${(b.inicio + s.desde).toFixed(2)},${(b.inicio + s.hasta).toFixed(2)})'`);
  }
}
const pago = plan.bloques.find((b) => b.bocina);
const pagado = pago ? pago.inicio + 0.1 : null;
const pista = audio(plan, pagado);
const final = path.join(SALIDA, "fiado-video-v2.mp4");
ffmpeg([...entradas, "-i", pista, "-filter_complex", filtros.join(";"), "-map", `[${previo}]`, "-map", `${n + 1}:a`, "-frames:v", String(cuadros(plan.total)),
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "copy", "-movflags", "+faststart", final]);

// Entregables.
const hora = (s) => {
  const ms = Math.round(s * 1000);
  const d = (v, l = 2) => String(v).padStart(l, "0");
  return `${d(Math.floor(ms / 3_600_000))}:${d(Math.floor(ms / 60_000) % 60)}:${d(Math.floor(ms / 1000) % 60)},${d(ms % 1000, 3)}`;
};
let k = 0;
writeFileSync(path.join(SALIDA, "fiado-video-v2.srt"),
  plan.bloques.flatMap((b) => b.subtitulos.map((s) => `${(k += 1)}\n${hora(b.inicio + s.desde)} --> ${hora(b.inicio + s.hasta)}\n${s.lineas.join("\n")}\n`)).join("\n"));
// Capítulos de YouTube: el primero en 0:00 y cada uno de 10 s o más.
const caps = plan.bloques.filter((b) => b.capitulo && !b.bocina).map((b) => ({ inicio: b.inicio, titulo: b.capitulo }));
for (let i = caps.length - 1; i >= 1; i -= 1) {
  const fin = i + 1 < caps.length ? caps[i + 1].inicio : plan.total;
  if (fin - caps[i].inicio < 10) caps.splice(i, 1);
}
if (caps.length > 1 && caps[1].inicio < 10) caps.splice(1, 1);
writeFileSync(path.join(SALIDA, "capitulos-v2.txt"), `${caps.map((c) => `${reloj(c.inicio)} ${c.titulo}`).join("\n")}\n`);
writeFileSync(path.join(SALIDA, "tiempos-criterios-v2.txt"),
  `${plan.bloques.filter((b) => b.criterio).map((b) => `${b.criterio} (${b.peso}): segundo ${Math.floor(b.inicio)} (${reloj(b.inicio)})`).join("\n")}\n`);

// Ocho cuadros de muestra: uno por momento clave.
const carpeta = path.join(SALIDA, "cuadros-v2");
mkdirSync(carpeta, { recursive: true });
const de = (id) => plan.bloques.find((b) => b.id === id);
const planoDe = (id, i) => plan.planos.filter((p) => p.bloque.id === id)[i];
const momentos = [
  ["1-gancho", de("gancho").inicio + 3],
  ["2-impacto-letrero", de("impacto").inicio + 1.6],
  ["3-empleado", planoDe("impacto", 1).inicio + planoDe("impacto", 1).segundos * 0.75],
  ["4-pagado", (pagado ?? 0) + 1.6],
  ["5-confirmacion", planoDe("codi-b", 2).inicio + planoDe("codi-b", 2).segundos * 0.6],
  ["6-mostrador", planoDe("experiencia", 3).inicio + planoDe("experiencia", 3).segundos * 0.7],
  ["7-limite", planoDe("originalidad", 3).inicio + planoDe("originalidad", 3).segundos * 0.8],
  ["8-pruebas", planoDe("tecnica", 1).inicio + 2],
];
for (const [nombre, t] of momentos) ffmpeg(["-ss", t.toFixed(2), "-i", final, "-frames:v", "1", path.join(carpeta, `${nombre}.png`)]);

console.log(plan.planos.map((p) => `${reloj(p.inicio).padStart(5)} ${p.bloque.id.padEnd(13)} ${p.segundos.toFixed(2).padStart(6)} s  ${p.imagen ?? `${p.toma} ${p.desde.toFixed(1)}–${p.hasta.toFixed(1)} ×${p.velocidad.toFixed(2)}`}`).join("\n"));
if (pagado != null) console.log(`«Pagado» en ${pagado.toFixed(2)} s; bocina en ${(pagado + BOCINA_TRAS_DING).toFixed(2)} s.`);
console.log(readFileSync(path.join(SALIDA, "tiempos-criterios-v2.txt"), "utf8"));
console.log(`Duración final: ${duracion(final).toFixed(2)} s (${reloj(duracion(final))}) → ${final}`);
