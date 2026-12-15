# Política de seguridad

## Cómo reportar una vulnerabilidad

Usa el reporte privado de GitHub. No abras un issue público ni un PR con los detalles.

1. Entra a la pestaña **Security** de este repositorio.
2. Elige **Report a vulnerability**.
3. Describe el problema, cómo reproducirlo y qué impacto le ves.

Enlace directo: <https://github.com/Hugo510/fiado/security/advisories/new>

El reporte solo lo ve el equipo. No mandes reportes por correo ni por redes sociales.

## Qué incluir

- La ruta, pantalla o archivo afectado.
- Pasos para reproducirlo, con datos ficticios.
- Qué podría hacer un atacante con eso.

No incluyas datos personales reales, llaves ni contraseñas. Si encontraste un secreto expuesto, di dónde está sin copiar su valor.

## Qué esperar

- Acuse de recibo en un plazo de 5 días hábiles.
- Una respuesta con el análisis y el plan cuando se confirme el problema.
- Crédito en la nota de corrección, si lo quieres.

## Alcance

Entra el código de este repositorio y el sitio desplegado de Fiado. No entran pey, AWS, los bancos ni CoDi: sus fallas se reportan a cada uno.

Al probar:

- Usa $0.01 si necesitas hacer un pago. Los pagos son reales.
- No mandes solicitudes de cobro a celulares que no sean tuyos.
- No hagas pruebas de saturación ni de denegación de servicio.
- No entres a datos que no sean tuyos; si los ves por accidente, detente y repórtalo.

## Versiones

Solo se corrige la rama `main`, que es la que está desplegada.

Los controles vigentes y las limitaciones conocidas están en [docs/seguridad.md](docs/seguridad.md).
