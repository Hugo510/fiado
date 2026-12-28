# Registro de cambios

Los cambios notables de Fiado se anotan en este archivo.

El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa [versionado semántico](https://semver.org/lang/es/).

## [Unreleased]

### Documentación

- **Estado dormido en AWS:** `docs/despliegue.md` explica qué se apagó el 28 de diciembre de 2026 (el programador del día de pago y las acciones de las alarmas), el riesgo de reactivarlo con un `cdk deploy` y cómo despertarlo o volver a dormirlo.

## [1.0.0] - 2026-12-15

Entrega al Hackatón México 2026.

### Agregado

- **Tres formas de cobro CoDi con pey:** código QR, solicitud al celular y link de pago.
- **Webhook de pey** con firma Standard Webhooks obligatoria e idempotencia por `webhook-id` y por `transactionId`; el pago se aplica una sola vez. «Verificar el pago» concilia por el mismo camino si el aviso no llega.
- **Comprobante verificable** sin sesión, con enlace firmado.
- **Roles de dueña y empleado,** con permisos en el servidor: el empleado no ve acumulados ni el celular completo.
- **Mi cuenta:** el cliente ve su deuda y paga desde su celular, sin instalar nada ni crear cuenta.
- **Día de pago:** el cliente o la tienda eligen cuándo se manda el cobro, y la tienda ve quién cobra hoy.
- **Límite de crédito** por cliente.
- **Nota en duda:** el cliente marca una nota que no reconoce y la tienda la resuelve.
- **Se pagó por fuera:** registrar un pago en efectivo o por otro medio.
- **Por revisar:** bandeja de pagos que no cuadran (segundo pago, monto distinto, sin cobro activo, otra tienda u otra API key); no mueven saldos hasta que la dueña decide.
- **Mostrador con Voz de Fiado:** aviso en pantalla y en la bocina cuando llega un pago.
- **Página de inicio** pública.
- **Mandar la cuenta por WhatsApp.**
- **Infraestructura en AWS con CDK:** cuatro stacks con Lambda, API Gateway, DynamoDB, Cognito, S3 y CloudFront.
- **Pruebas de humo en producción,** con pagos reales de un centavo.

### Apagado en esta entrega

- **Alta de tiendas** con su propia CLABE: está hecha y detrás del interruptor `selfServiceStores`, apagado. Falta probarla con Cognito y pey reales antes de encenderla.

[Unreleased]: https://github.com/Hugo510/fiado/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/Hugo510/fiado/releases/tag/v1.0.0
