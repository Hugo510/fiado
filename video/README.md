# Video de entrega

Herramientas para armar el video del hackatón desde la PC. Los scripts y el guion
viven aquí; los audios, las tomas y el render van a `video/salida/`, que git ignora.

| Paso | Comando | Qué hace |
| --- | --- | --- |
| Tomas | `node video/tomas.mjs 1 2 6` o `todas` | Graba cada escena sobre la tienda real, con navegador visible de 390 × 844. La 4 se detiene para que una persona pague $0.01 con el código. |
| Limpieza | `node video/tomas.mjs limpiar` | Comprueba que el cliente de la escena 9 quedó sin límite de crédito. |
| Arquitectura | `node video/arquitectura.mjs` | Dibuja el diagrama Mermaid del README con la marca. |
| Voces | `node video/voz.mjs voces`, `biblioteca`, `muestras <id> <id>` | Lista voces y deja muestras de unos 10 s. |
| Narración | `node video/voz.mjs plan` y `narrar` | Un audio por escena de `guion.json`, con la hora de cada letra para los subtítulos. |
| Cuadros | `node video/montaje.mjs cuadros` | Seis cuadros de muestra antes del render. |
| Montaje | `node video/montaje.mjs` | `fiado-video.mp4`, `fiado-video.srt`, `capitulos.txt` y `tiempos-criterios.txt`. |

## Versión 2, por rúbrica

La versión entregada es la 2: un bloque por criterio del jurado, con la narración por bloque.

| Paso | Comando | Qué hace |
| --- | --- | --- |
| Tomas extra | `node video/tomas.mjs 11 12` | Confirmación del número (no se manda), link de pago (se cancela) y «Se pagó por fuera». |
| Audio | `node video/voz2.mjs narrar`, `efectos`, `musica` | Narración por bloque de `guion-v2.json`, efectos y música instrumental. |
| Montaje | `node video/montaje2.mjs` | `fiado-video-v2.mp4`, su `.srt`, capítulos, segundos por criterio y ocho cuadros de muestra. Sin `audios/v2/musica.mp3`, sale sin música. |

Antes de la primera vez: `npm --prefix video install` (Mermaid) y `npm --prefix e2e install` (Playwright).

## Reglas

- La pantalla de entrar nunca se graba: la grabación empieza con la sesión ya iniciada.
- Las contraseñas se leen de `../fiado-secretos/cuentas.txt` y la llave de ElevenLabs de
  `ELEVENLABS_API_KEY` o de `../fiado-secretos/elevenlabs.env`. Nada de eso se imprime ni entra al repositorio.
- Ninguna solicitud de cobro sale al celular de nadie: el navegador de las tomas la corta.
- Solo cobros de $0.01 y nada destructivo. El límite de la escena 9 se pone y se quita en la misma corrida.
- La voz del narrador es distinta a la de la bocina; el montaje usa los clips reales de
  `web/public/voz/fiado` en el cuadro en que aparece «Pagado».
