"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { cx } from "@/lib/cx";
import { TRAZO } from "./botones";
import { MarcaCasilla } from "./Casilla";
import { INPUT_CLASS } from "./Field";
import { Sheet } from "./Sheet";

interface Props<T extends string | number> {
  readonly label: string;
  /** Título de la hoja donde se elige: «Hora del primer cobro». */
  readonly title: string;
  readonly value: T;
  readonly options: ReadonlyArray<readonly [T, string]>;
  readonly onChange: (value: T) => void;
  readonly invalid?: boolean;
}

/**
 * Lista para elegir una opción entre varias. El campo dice lo elegido y, al
 * tocarlo, abre una hoja con las opciones: nada de listas del sistema.
 */
export function Selector<T extends string | number>({
  label,
  title,
  value,
  options,
  onChange,
  invalid,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const valueId = useId();
  const current = options.find(([option]) => option === value)?.[1] ?? "";
  return (
    <div className="grid gap-2">
      <span id={labelId} className="text-etiqueta text-tinta">
        {label}
      </span>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-labelledby={`${labelId} ${valueId}`}
        onClick={() => setOpen(true)}
        className={cx(
          INPUT_CLASS,
          "flex items-center justify-between gap-2 text-left font-extrabold",
          // El error se dice con palabras junto al campo; aquí solo se marca cuál es.
          invalid && "border-tinta bg-amarillo-tenue",
        )}
      >
        <span id={valueId} className="min-w-0 truncate">
          {current}
        </span>
        <ChevronDown className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div role="radiogroup" aria-label={title} className="grid gap-2 pb-5">
          {options.map(([option, text]) => {
            const chosen = option === value;
            return (
                <button
                  key={String(option)}
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  onClick={() => {
                    onChange(option);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex min-h-fila w-full items-center gap-3 rounded-radio border-(length:--borde-ancho) px-4 text-left text-nombre",
                    chosen ? "border-tinta bg-amarillo-tenue" : "border-borde bg-fondo",
                  )}
                >
                  <MarcaCasilla redonda checked={chosen} />
                  {text}
                </button>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}
