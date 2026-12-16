// Escena de arquitectura: el diagrama Mermaid del README, con la marca.
//   node video/arquitectura.mjs   →  video/salida/graficos/arquitectura.png (1920 × 1080)
import { readFileSync } from "node:fs";
import path from "node:path";
import { abrirEstudio } from "./lib/graficos.mjs";
import { MARCA, REPO } from "./lib/rutas.mjs";

const LISTA = [
  ["AWS CDK", "Cuatro stacks en TypeScript"],
  ["Lambdas en Python", "Arquitectura limpia"],
  ["DynamoDB", "Una sola tabla"],
  ["Cognito", "Dueña y empleado"],
  ["Alarmas", "CloudWatch y SNS"],
  ["Pruebas", "Unitarias, de punta a punta y CI"],
];

function diagramaDelReadme() {
  const readme = readFileSync(path.join(REPO, "README.md"), "utf8");
  const match = /```mermaid\r?\n([\s\S]*?)```/.exec(readme);
  if (!match) throw new Error("El README no tiene un diagrama Mermaid.");
  // Mismo diagrama, acomodado de arriba abajo: llena mejor el espacio junto a la lista.
  return match[1].replace(/^flowchart LR/, "flowchart " + (process.env.DIAGRAMA_SENTIDO ?? "TB"));
}

const estudio = await abrirEstudio();
try {
  const { page } = estudio;
  const svg = await page.evaluate(
    async ({ texto, marca }) => {
      const { default: mermaid } = await import("/mermaid/mermaid.esm.min.mjs");
      mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        fontFamily: "Nunito, sans-serif",
        // El peso va en el CSS del propio diagrama para que Mermaid mida el texto ya en negrita.
        themeCSS: ".nodeLabel,.edgeLabel,.cluster-label,.label{font-family:Nunito,sans-serif;font-weight:800} .flowchart-link{stroke-width:2.2px} .node rect,.node path,.cluster rect{stroke-width:1.8px}",
        flowchart: { htmlLabels: true, curve: "basis", nodeSpacing: 34, rankSpacing: 54, padding: 14 },
        themeVariables: {
          fontFamily: "Nunito, sans-serif",
          fontSize: "19px",
          background: marca.blanco,
          primaryColor: "#ffe7d9",
          primaryBorderColor: marca.paprika,
          primaryTextColor: marca.tinta,
          lineColor: marca.paprika,
          secondaryColor: "#fff1c9",
          tertiaryColor: marca.blanco,
          clusterBkg: "#fffaf6",
          clusterBorder: "#e9c9b8",
          edgeLabelBackground: marca.blanco,
        },
      });
      // Las fuentes ya cargadas: Mermaid mide el texto con Nunito.
      document.body.style.cssText = "font-family:Nunito,sans-serif;font-weight:800";
      const estilo = document.createElement("style");
      estilo.textContent = [700, 800, 900]
        .map((peso) => `@font-face{font-family:Nunito;font-weight:${peso};src:url(/fonts/nunito-latin-${peso}-normal.woff2) format("woff2")}`)
        .join("");
      document.head.append(estilo);
      await Promise.all([700, 800, 900].map((peso) => document.fonts.load(`${peso} 19px Nunito`)));
      return (await mermaid.render("arquitectura", texto)).svg;
    },
    { texto: diagramaDelReadme(), marca: MARCA },
  );
  const archivo = await estudio.foto(
    "arquitectura",
    `<main>
       <section class="diagrama">${svg}</section>
       <aside>
         <h1>Arquitectura</h1>
         <ul>${LISTA.map(([que, como]) => `<li><strong>${que}</strong><span>${como}</span></li>`).join("")}</ul>
       </aside>
     </main>`,
    {
      estilo: `
        body{background:${MARCA.blanco}}
        main{display:flex;width:100%;height:892px;padding:36px 64px 8px;gap:48px;align-items:center}
        .diagrama{flex:1;height:100%;display:flex;align-items:center;justify-content:center}
        .diagrama svg{width:100%;height:100%;max-width:none!important;font-weight:700}
        aside{width:430px;flex:none}
        h1{font-size:60px;font-weight:900;color:${MARCA.paprika};margin-bottom:28px;letter-spacing:-.5px}
        ul{list-style:none;display:flex;flex-direction:column;gap:18px}
        li{display:flex;flex-direction:column;padding-left:22px;border-left:8px solid ${MARCA.paprika}}
        li strong{font-size:36px;font-weight:900;line-height:1.15}
        li span{font-size:25px;font-weight:700;color:#6f625a}
      `,
    },
  );
  console.log(archivo);
} finally {
  await estudio.cerrar();
}
