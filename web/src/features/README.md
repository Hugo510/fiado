# features

Un directorio por funcionalidad. Cada uno contiene sus pantallas y hojas; lo
compartido vive en `components/ui` (piezas visuales) y `lib` (API, dinero, fechas).

| Directorio | Qué contiene |
| --- | --- |
| `sesion` | Proveedores de identidad (Cognito y local), sesión, inicio de sesión y cuenta |
| `clientes` | Libreta, cuenta del cliente, alta de cliente y anotar fiado |
| `cobros` | Elegir canal, pantalla del cobro y dibujo del QR |
| `mostrador` | Avisos de pago, de nota en duda y de caso por revisar: consulta periódica de eventos, campanita y voz |
| `bocina` | Estado y ajustes de la bocina, «Activar la bocina» y el modo mostrador |
| `dudas` | Notas en duda en la Libreta, resolver una duda y «Se pagó por fuera» |
| `tablero` | «Fiado en la calle»: antigüedad, quién debe más, la semana y lo cerrado, solo del dueño |
| `corte` | Corte del día e historial, solo del dueño |
