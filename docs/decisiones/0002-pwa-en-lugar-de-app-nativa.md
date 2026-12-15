# 0002. PWA en lugar de app nativa

Estado: aceptada (5 de diciembre de 2026).

## Contexto

El tendero usa su propio celular, casi siempre Android, y el cliente abre su cuenta desde un enlace que le llega por mensaje. Pedirle a cualquiera de los dos que instale una app desde una tienda de aplicaciones es un paso que muchos no dan. El hackatón tampoco deja tiempo para publicar y revisar dos apps.

## Decisión

La aplicación es una PWA: Next.js exportado como sitio estático en S3 y CloudFront, pensado primero para el celular, instalable desde el navegador. El service worker guarda solo el cascarón del sitio; nunca respuestas de la API ni registros hechos sin conexión.

Implementación: [`web/`](../../web/), [`manifest.ts`](../../web/src/app/manifest.ts), [`sw.js`](../../web/public/sw.js), [`web-stack.ts`](../../infra/lib/web-stack.ts).

## Consecuencias

- El cliente paga desde un enlace, sin instalar nada ni crear cuenta.
- Un solo código para tendero, cliente y mostrador; se actualiza al desplegar.
- No hay notificaciones nativas: el aviso al cliente lo da su banco (CoDi) y el del mostrador se consulta cada pocos segundos.
- Sin conexión no se puede anotar ni cobrar. Es deliberado: un fiado anotado sin conexión podría perderse o duplicarse.
