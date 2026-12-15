/**
 * Enlace de WhatsApp con el texto ya escrito. Fiado no envía nada: abre WhatsApp
 * en el teléfono de quien toca el botón, y esa persona decide a quién y si lo manda.
 */
const MEXICO = "52";

/** Con celular (10 dígitos) abre ese chat; sin él, WhatsApp pregunta a quién. */
export function whatsappUrl(text: string, phone?: string | null): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  const number = digits.length === 10 ? `${MEXICO}${digits}` : "";
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}
