/**
 * Regresa a la pantalla anterior. Quien abrió la página directo (un enlace, una
 * pestaña nueva) no tiene a dónde regresar: va a `fallback`.
 */
export function goBack(fallback: string): void {
  if (window.history.length > 1) window.history.back();
  else window.location.assign(fallback);
}
