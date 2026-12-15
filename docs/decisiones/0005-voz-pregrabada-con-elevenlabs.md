# 0005. Voz pregrabada con ElevenLabs

Estado: aceptada (15 de diciembre de 2026).

## Contexto

El modo mostrador anuncia cada pago en voz alta, como las bocinas de cobro de los comercios. La voz del navegador cambia de un teléfono a otro, a veces no existe en español de México y suena robótica. Llamar a un servicio de voz en cada pago agregaría costo, latencia, una llave en producción y mandaría datos del cobro a un tercero.

## Decisión

Los audios se generan una sola vez con ElevenLabs, desde una máquina de desarrollo, a partir de un catálogo cerrado de palabras (números y avisos): 124 clips que se sirven desde el propio sitio. El navegador arma cada frase encadenando clips. Si un audio falta, usa la voz del navegador.

Implementación: [`vozFiado.ts`](../../web/src/features/mostrador/vozFiado.ts), [`voz.ts`](../../web/src/features/mostrador/voz.ts), [`generar-voz.mjs`](../../web/scripts/generar-voz.mjs), audios en [`web/public/voz/`](../../web/public/voz/).

## Consecuencias

- La misma voz en todos los dispositivos, sin costo por pago y sin llamadas a terceros desde producción.
- ElevenLabs nunca recibe datos de clientes: solo las palabras del catálogo.
- Solo se pueden decir frases que el catálogo cubre. El nombre del cliente no se puede pregrabar: si el dispositivo lo tiene encendido, lo dice aparte la voz del teléfono.
- Cambiar la voz o una palabra exige regenerar los audios y volver a desplegar el sitio.
