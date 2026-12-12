/**
 * Lo que se le dice a la persona cuando la API falla. Los errores de Fiado traen
 * `code` y un mensaje en español; los demás (la plataforma, un 500 sin atrapar)
 * llegan en inglés y no se muestran.
 */
export function serverMessage(
  status: number,
  error: { readonly code?: string; readonly message?: string },
): string {
  if (error.code && error.message) return error.message;
  if (status === 429) return "Hay demasiadas consultas. Espera un momento e intenta de nuevo.";
  if (status >= 500) return "Algo falló de nuestro lado. Intenta de nuevo en un momento.";
  return "La operación no se pudo completar.";
}
