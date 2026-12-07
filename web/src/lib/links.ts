/**
 * Enlaces públicos de Fiado. El token viaja en el fragmento (#t=, #r=): el
 * navegador no lo envía al servidor ni aparece en registros ni en Referer.
 */

/** Lee `clave=valor` del fragmento de la dirección. Vacío si no está. */
export function fragmentValue(hash: string, key: string): string {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  return (params.get(key) ?? "").trim();
}

/** Dirección completa de Mi cuenta para compartir. */
export function accountUrl(origin: string, token: string): string {
  return `${origin}/mi-cuenta/#t=${token}`;
}

/** Dirección completa que comprueba un comprobante en vivo. */
export function receiptUrl(origin: string, token: string): string {
  return `${origin}/comprobante/#r=${token}`;
}
