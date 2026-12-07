/**
 * La palomita de la marca, que se traza una vez al aparecer. Marca el momento
 * en que un cobro pasa a pagado; con "reducir movimiento" aparece ya trazada.
 */
export function Palomita({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" aria-hidden className={className}>
      <path
        d="M10 26l10 10 18-22"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="48"
        className="animate-draw"
      />
    </svg>
  );
}
