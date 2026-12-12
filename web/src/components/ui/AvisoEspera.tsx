import type { ReactNode } from "react";

interface Props {
  readonly children: ReactNode;
  /** Contador o dato corto a la derecha, por ejemplo «5:42». */
  readonly contador?: ReactNode;
  /** Qué cuenta el contador, antes de la cifra: «Vence en». */
  readonly etiqueta?: string;
}

/** Franja amarilla: algo está en espera y la pantalla se actualiza sola. */
export function AvisoEspera({ children, contador, etiqueta }: Props) {
  return (
    <div className="flex min-h-flotante flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue px-4 py-2 text-cuerpo font-black text-tinta">
      <p role="status" className="flex items-center gap-3">
        <span aria-hidden className="size-3 shrink-0 rounded-total bg-paprika" />
        {children}
      </p>
      {contador && (
        <p>
          {etiqueta && `${etiqueta} `}
          <span role="timer" aria-live="off">
            {contador}
          </span>
        </p>
      )}
    </div>
  );
}
