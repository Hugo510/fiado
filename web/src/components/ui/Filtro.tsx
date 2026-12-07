import type { ButtonHTMLAttributes } from "react";
import { cx } from "@/lib/cx";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly selected: boolean;
}

/** Filtro o concepto: blanco con canto; el elegido se rellena de tinta. */
export function Filtro({ selected, className, children, ...rest }: Props) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cx(
        "inline-flex min-h-filtro shrink-0 items-center justify-center rounded-radio-sm px-4 text-etiqueta relieve relieve-sm toque-extendido",
        selected
          ? "bg-tinta text-fondo relieve-tinta"
          : "border-(length:--borde-ancho) border-borde bg-fondo text-tinta",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
