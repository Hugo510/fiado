# features

Un directorio por funcionalidad. Cada uno contiene sus pantallas y hojas; lo
compartido vive en `components/ui` (piezas visuales) y `lib` (API, dinero, fechas).

| Directorio | Qué contiene |
| --- | --- |
| `sesion` | Proveedores de identidad (Cognito y local), sesión, inicio de sesión y cuenta |
| `clientes` | Libreta, cuenta del cliente, alta de cliente y anotar fiado |
| `cobros` | Elegir canal, pantalla del cobro y dibujo del QR |
| `mostrador` | Aviso de "pagado": consulta periódica de eventos y campanita |
| `corte` | Corte del día e historial, solo del dueño |
