import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

/** El cuadro de una casilla o el punto de una opción, dibujado por la marca. */
export function MarcaCasilla({ checked, redonda = false }: { checked: boolean; redonda?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        "grid size-7 shrink-0 place-items-center",
        redonda ? "rounded-total" : "rounded-radio-sm",
        checked
          ? "bg-tinta text-fondo"
          : "border-(length:--borde-ancho) border-borde-fuerte bg-fondo text-fondo",
      )}
    >
      {redonda ? (
        <span className={cx("size-2.5 rounded-total", checked ? "bg-fondo" : "bg-transparent")} />
      ) : (
        <Check className="size-4" strokeWidth={4} />
      )}
    </span>
  );
}

/** El foco de un control escondido se dibuja en la pieza que lo envuelve. */
export const FOCO_DENTRO =
  "relative has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-tinta";
/**
 * El control real, invisible y del tamaño de toda la pieza: el toque, el
 * teclado y los lectores de pantalla llegan a él. La pieza lleva `FOCO_DENTRO`.
 */
export const CONTROL_ESCONDIDO = "absolute inset-0 size-full cursor-pointer opacity-0";

interface Props {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly className?: string;
  /** Lo que se acepta al marcarla: el texto completo es la etiqueta. */
  readonly children: ReactNode;
}

/**
 * Casilla de la marca: toda la fila se toca. El control real queda escondido
 * para el teclado y los lectores de pantalla.
 */
export function Casilla({ checked, onChange, className, children }: Props) {
  return (
    <label
      className={cx(
        "flex min-h-toque cursor-pointer items-center gap-3 rounded-radio",
        FOCO_DENTRO,
        className,
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className={CONTROL_ESCONDIDO}
      />
      <MarcaCasilla checked={checked} />
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}
