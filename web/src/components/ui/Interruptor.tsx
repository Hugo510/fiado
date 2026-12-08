import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

interface Props {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly title: string;
  /** Lo que pasa en el estado actual, dicho con palabras. */
  readonly note?: ReactNode;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
}

/**
 * Interruptor de la marca: una fila completa que se toca. El estado se lee en
 * la palabra «Encendido» o «Apagado», no solo en la posición ni en el color.
 */
export function Interruptor({ checked, onChange, title, note, busy, disabled, className }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx("flex min-h-toque w-full items-center gap-3 text-left", className)}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-nombre break-words">{title}</span>
        {note && <span className="block text-nota font-bold text-tinta-suave">{note}</span>}
      </span>
      <span className="grid shrink-0 justify-items-center gap-1">
        <span
          aria-hidden
          className={cx(
            "flex h-8 w-14 items-center rounded-total border-(length:--borde-ancho) px-0.5 transition-colors",
            checked ? "justify-end border-tinta bg-tinta" : "justify-start border-borde-fuerte bg-fondo-hundido",
          )}
        >
          <span
            className={cx(
              "size-6 rounded-total",
              checked ? "bg-fondo" : "border-(length:--borde-ancho) border-borde-fuerte bg-fondo",
            )}
          />
        </span>
        <span aria-hidden className="text-nota font-extrabold text-tinta">
          {checked ? "Encendido" : "Apagado"}
        </span>
      </span>
    </button>
  );
}
