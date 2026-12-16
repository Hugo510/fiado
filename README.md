# Fiado

![Fiado: la libreta de fiado de la tienda, con cobro CoDi](docs/marca/fiado-encabezado-1500x500.png)

**La libreta de fiado de la tiendita, con cobro CoDi: el tendero anota, el cliente paga desde su celular y la deuda se salda sola.**

[![CI](https://github.com/Hugo510/fiado/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hugo510/fiado/actions/workflows/ci.yml)

[Sitio](https://d13kt09jtd9l2z.cloudfront.net) · [Video](https://youtu.be/bOYhRVMbCbs) · [Guía del jurado](#para-el-jurado)

Proyecto del equipo AMIR para el Hackatón México 2026. El estado entregado al hackatón es la versión [v1.0.0](https://github.com/Hugo510/fiado/releases/tag/v1.0.0); los cambios están en [CHANGELOG.md](CHANGELOG.md).

<p align="center">
  <img src="docs/capturas/readme/libreta.png" alt="Libreta de la tienda con lo que está por cobrar" width="24%">
  <img src="docs/capturas/readme/cobro-pagado.png" alt="Cobro pagado con CoDi" width="24%">
  <img src="docs/capturas/readme/comprobante.png" alt="Comprobante del pago" width="24%">
  <img src="docs/capturas/readme/mi-cuenta.png" alt="Mi cuenta, la vista del cliente" width="24%">
</p>

Capturas de la prueba de humo en producción del 15 de diciembre de 2026, con datos ficticios.

## Para el jurado

- **Sitio:** <https://d13kt09jtd9l2z.cloudfront.net> (pensado para el celular; también funciona en computadora).
- **Cuentas:** `duena@jurado.fiado.example` (dueña) y `empleado@jurado.fiado.example` (empleado). Las contraseñas están en el campo de instrucciones del portal del hackatón.
- **Aviso:** los pagos son reales y llegan a la cuenta de la tienda. Por eso el recorrido usa **$0.01** en cada pago. Los clientes de ejemplo («Tienda El Girasol») tienen números ficticios y no reciben solicitudes al celular: el servidor las rechaza.

### Recorrido de unos 10 minutos

1. **Entrar** como dueña. La libreta muestra a los seis clientes de ejemplo.
2. **Agregarte como cliente** con tu nombre y tu propio celular (el de tu banca con CoDi).
3. **Anotar con centavos:** anótate un fiado de $0.01.
4. **Cobrar con QR:** elige cobrar con código y escanéalo con la app de tu banco. La pantalla pasa a «Pagado» sola, cuando llega el aviso de pey.
5. **Comprobante:** ábrelo y abre su enlace en una ventana privada. Sin sesión dice «Válido. Este pago sí se recibió.»
6. **Mi cuenta:** anota otro $0.01, comparte la cuenta del cliente (enlace o WhatsApp), ábrela sin sesión y paga desde ahí.
7. **Solicitud al celular:** anota otro $0.01 y manda el cobro a tu celular. Te llega la solicitud en la app de tu banco; acéptala.
8. **Link de pago:** anota otro $0.01 y cobra con link (se enciende en Ajustes del negocio si no aparece). Ábrelo y paga.
9. **Empleado:** cierra sesión y entra con la cuenta de empleado. Puede anotar y cobrar, pero no ve Corte, En la calle ni Ajustes del negocio, y del celular solo ve los últimos cuatro dígitos.
10. **Dueña otra vez:** revisa **Corte** (lo cobrado hoy), **En la calle** (lo que se debe), **Por revisar** (pagos que no cuadraron) y el **modo mostrador** desde Ajustes, con la «Voz de Fiado» que anuncia cada pago.
11. **Límite de crédito:** ponte un límite de $1.00 e intenta anotar $2.00. Dice «Pasa el límite» y no anota nada.

### Cómo usamos el API de pey

| Qué | Llamada | Dónde |
| --- | --- | --- |
| Cobro con código QR | `POST /codi/qr` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py) |
| Solicitud de cobro al celular | `POST /codi/pn` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py) |
| Link de pago | `POST /payment-link/create` | [pey_client.py](services/src/fiado/infrastructure/pey_client.py), [charges.py](services/src/fiado/application/charges.py) |
| Aviso de pago | Webhook firmado con Standard Webhooks; la firma nunca se desactiva | [webhook_verifier.py](services/src/fiado/infrastructure/webhook_verifier.py), [webhook.py](services/src/fiado/entrypoints/webhook.py) |
| Aplicar el pago una sola vez | Idempotencia por `webhook-id` y por `transactionId`, en una transacción de DynamoDB | [record_payments.py](services/src/fiado/application/record_payments.py), [dynamodb_payment_inbox.py](services/src/fiado/infrastructure/dynamodb_payment_inbox.py) |
| Conciliar si el aviso no llega | `GET /transaction/...`, con el mismo caso de uso que el webhook | [verify_payment.py](services/src/fiado/application/verify_payment.py) |

### Dónde ver cada criterio

| Criterio (peso) | Segundo del video | Qué se ve | Código |
| --- | --- | --- | --- |
| Uso de CoDi y API de pey (30 %) | 0:36 | QR, solicitud al celular y link de pago; la pantalla dice «Pagado» sola al llegar el webhook | [pey_client.py](services/src/fiado/infrastructure/pey_client.py), [receive_pey_webhook.py](services/src/fiado/application/receive_pey_webhook.py), [charges.py](services/src/fiado/application/charges.py) |
| Impacto (25 %) | 0:11 | La libreta de fiado de la tienda, el cliente que paga desde «Mi cuenta», día de pago y límite de crédito | [customers.py](services/src/fiado/application/customers.py), [public_account.py](services/src/fiado/application/public_account.py), [paydays.py](services/src/fiado/application/paydays.py) |
| Ejecución técnica (15 %) | 2:05 | Pago aplicado una vez, bandeja «Por revisar» para lo que no cuadra, pruebas y CI | [settlement.py](services/src/fiado/domain/settlement.py), [test_settlement.py](services/tests/test_settlement.py), [infra/lib/](infra/lib/), [ci.yml](.github/workflows/ci.yml) |
| Experiencia y diseño (15 %) | 1:23 | Móvil primero, PWA, modo oscuro, captura de montos con centavos y Voz de Fiado en el mostrador | [web/src/features/](web/src/features/), [vozFiado.ts](web/src/features/mostrador/vozFiado.ts), [tokens.css](web/src/app/tokens.css) |
| Originalidad (15 %) | 1:43 | Fiado de dos lados: comprobante verificable sin sesión, notas en duda y mostrador que habla | [receipts.py](services/src/fiado/application/receipts.py), [disputes.py](services/src/fiado/application/disputes.py), [fiado-de-dos-lados.md](docs/fiado-de-dos-lados.md) |

### Prueba de humo en producción (15 de diciembre de 2026)

Recorrido automatizado con Playwright sobre el sitio real, a 375 × 812, con pagos de $0.01 hechos por una persona desde su banco ([humo-prod.spec.ts](e2e/humo/humo-prod.spec.ts)). Resultado: **8 de 8 pasos pasaron**, sin errores de consola.

| Paso | Qué se comprobó | Resultado |
| --- | --- | --- |
| a | Inicio público, entrar y libreta | Pasó |
| b | Cliente nuevo y nota de $0.01 | Pasó |
| c | Cobro con código y aviso de pey | Pasó |
| d | Comprobante válido sin sesión | Pasó |
| e | Pago de $0.01 desde Mi cuenta | Pasó |
| f | Límite de crédito: «Pasa el límite» | Pasó |
| g | Empleado con permisos reducidos | Pasó |
| h | Corte, En la calle, Por revisar, mostrador y Voz de Fiado | Pasó |

Los avisos de pey llegaron entre **1 y 5 s** después de la hora de pago que reporta pey (cuatro pagos medidos: 5, 2, 3 y 1 s). Fuente: el reporte que genera la propia prueba, que no se sube al repositorio.

## Arquitectura

![Arquitectura de Fiado en AWS](docs/arquitectura-aws.png)

Diagrama hecho en Eraser. Cuatro stacks de CDK en us-east-2; el flujo del pago con pey y CoDi va en paprika.

```mermaid
flowchart LR
  T[Dueña y empleado]
  C[Cliente con su enlace]
  B[App del banco]
  PEY[pey / CoDi]

  subgraph AWS
    CF[CloudFront + S3<br/>PWA en Next.js]
    COG[Cognito<br/>dueño y empleado]
    API[HTTP API<br/>API Gateway]
    subgraph LAM[Lambdas en Python]
      L1[API]
      L2[Pública<br/>Mi cuenta y comprobantes]
      L3[Webhook]
      L4[Día de pago]
    end
    SCH[EventBridge Scheduler]
    DB[(DynamoDB<br/>una tabla)]
    PS[Parameter Store<br/>SecureString]
    AL[Alarmas de CloudWatch]
    SNS[SNS]
  end

  T --> CF
  C --> CF
  T -. inicia sesión .-> COG
  CF --> API
  API -- token de Cognito --> L1
  API -- enlace firmado --> L2
  API -- firma Standard Webhooks --> L3
  SCH -- cada 15 min --> L4
  LAM --> DB
  LAM -. secretos .-> PS
  LAM --> AL
  AL --> SNS
  LAM -- crean cobros --> PEY
  PEY -- código o solicitud --> B
  B -- pago --> PEY
  PEY -- webhook firmado --> API
```

Cuatro stacks de CDK (`FiadoData`, `FiadoAuth`, `FiadoApi`, `FiadoWeb`). Las Lambdas son Python con arquitectura limpia: el dominio no depende de AWS ni de pey. El detalle, el modelo de datos y la tabla de excepciones están en [docs/arquitectura.md](docs/arquitectura.md); las decisiones, en [docs/decisiones/](docs/decisiones/).

## Seguridad y privacidad

- El webhook de pey exige firma Standard Webhooks; sin firma válida no se procesa nada.
- Cada pago se aplica una sola vez: idempotencia por `webhook-id` y por `transactionId` en una transacción de DynamoDB.
- Dos roles de Cognito (dueño y empleado). Los permisos se deciden en el servidor y cada negocio solo ve sus datos.
- La llave de pey y los secretos viven en Parameter Store como `SecureString`, nunca en el código ni en el navegador.
- Cada Lambda tiene solo los permisos de IAM que usa: la del webhook no puede leer la llave de pey.
- Los enlaces de Mi cuenta y de comprobante van firmados con HMAC-SHA256; el de Mi cuenta caduca y se puede apagar.
- CloudFront manda HSTS, `frame-ancestors 'none'` y una política de contenido (CSP), hoy en modo de solo informe.
- Se guarda lo mínimo: nombre y celular. El empleado solo ve los últimos cuatro dígitos.

El modelo de amenazas, el archivo que implementa cada control y las limitaciones conocidas están en [docs/seguridad.md](docs/seguridad.md). Para reportar una vulnerabilidad, ve [SECURITY.md](SECURITY.md).

## Calidad

Conteo del 15 de diciembre de 2026, con `pytest --collect-only`, `node --test` y `playwright test --list`:

| Tipo | Cuántas | Dónde |
| --- | --- | --- |
| Unitarias de servicios (dominio y casos de uso) | 657 | [services/tests/](services/tests/) |
| Integración con DynamoDB Local | 64 | [services/tests/integration/](services/tests/integration/) |
| API de punta a punta contra el simulador de pey | 114 | [services/tests/e2e/](services/tests/e2e/) |
| Unitarias de la web | 182 | [web/tests/](web/tests/) |
| Infraestructura (stacks sintetizados) | 36 | [infra/test/](infra/test/) |
| Punta a punta en navegador (Playwright) | 52 | [e2e/tests/](e2e/tests/) |

- **CI:** cada PR corre lint, formato, todas las pruebas, la compilación estática y `cdk synth` de las dos variantes ([ci.yml](.github/workflows/ci.yml)). No despliega ni usa credenciales.
- **Secretos:** el CI revisa todo el historial con gitleaks ([.gitleaks.toml](.gitleaks.toml)).
- **Accesibilidad:** revisión automática con axe-core (reglas WCAG 2.1 A y AA) en [accesibilidad.spec.ts](e2e/tests/accesibilidad.spec.ts).
- **Producción:** la prueba de humo de arriba, con pagos reales de un centavo.

## Correr en local y desplegar

```bash
npm run dev   # API en :8787 y web en :3000, con DynamoDB Local y un simulador de pey
```

- [Guía de desarrollo local](docs/desarrollo-local.md): preparación, simulador de pey y webhooks firmados, pantallas, API y cómo verificar un cambio. No hace falta cuenta de AWS ni de pey.
- [Despliegue en AWS, paso a paso](docs/despliegue.md): cuenta nueva en el plan gratuito, secretos, webhook y costos.
- [Despliegue y operación](docs/operacion.md): comandos, puesta en marcha con pey, cuentas de prueba, métricas, alarmas y voz.

## Estructura del repositorio

```text
fiado/
├── infra/        AWS CDK en TypeScript: cuatro stacks
├── services/     Lambdas en Python: domain, application, infrastructure, entrypoints
│   ├── local/    herramientas de desarrollo (no se empaquetan)
│   └── tests/    unitarias, integración y API de punta a punta
├── web/          Next.js con TypeScript, exportado como sitio estático (PWA)
├── e2e/          recorridos con Playwright: local, demostración y humo en producción
├── scripts/      comandos del entorno local y de despliegue
└── docs/         arquitectura, seguridad, decisiones, despliegue y capturas
```

## Siguientes pasos

- [#36](https://github.com/Hugo510/fiado/issues/36): en apaisado, llevar «Anotar fiado» al riel lateral.
- [#37](https://github.com/Hugo510/fiado/issues/37): en la cuenta del cliente, leer solo los casos abiertos de «Por revisar».
- **Alta de tiendas con su propia CLABE:** está hecha y apagada (`selfServiceStores`). Falta probarla con Cognito y pey reales antes de encenderla; ve [docs/operacion.md](docs/operacion.md#alta-de-tiendas-nuevas-con-su-propia-clabe).
- Pasar la política de contenido (CSP) de solo informe a aplicada.
- Inicio de sesión con passkeys y segundo factor para la dueña.
- Borrado de clientes sin deuda desde la app.
- Aviso de mostrador por canal en vivo en lugar de consulta periódica.

## Componentes de terceros y créditos

Servicios y piezas de terceros que usa Fiado:

| Componente | Para qué | Qué datos recibe |
| --- | --- | --- |
| AWS (CDK, Lambda, API Gateway, DynamoDB, Cognito, S3, CloudFront) | Toda la infraestructura | Los datos del negocio, en la cuenta de AWS de la tienda |
| pey | Cobros CoDi (QR, solicitud al celular y link de pago) y sus avisos | Monto, concepto y celular del cobro |
| ElevenLabs | Voz de la bocina («Voz de Fiado») | Ninguno de clientes. Los audios se generaron una sola vez, desde una máquina de desarrollo, con las palabras del catálogo (números y avisos). La aplicación desplegada nunca llama a ElevenLabs |
| Next.js, React, Tailwind CSS, lucide-react, qrcode | Aplicación web | Ninguno: corren en el navegador |
| Nunito | Tipografía, servida desde el propio sitio | Ninguno |

## Convenciones

- Commits con [Conventional Commits](https://www.conventionalcommits.org/).
- Los montos se manejan en centavos, como enteros.
- Solo datos ficticios en el código, las pruebas y los commits. Nunca llaves ni secretos.
- Cómo trabajar en el repositorio: [CONTRIBUTING.md](CONTRIBUTING.md).

## Derechos

Copyright (c) 2026 Víctor Hugo Pérez Trujillo. Todos los derechos reservados.

El código se publica para su revisión en el Hackatón México 2026. No se concede permiso de uso, copia, modificación ni distribución sin autorización por escrito. El texto completo está en [LICENSE](LICENSE).
