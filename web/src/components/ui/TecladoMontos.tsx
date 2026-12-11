import { Delete } from "lucide-react";
import type { AmountKey } from "@/lib/amount";
import { cx } from "@/lib/cx";
import { TRAZO } from "./botones";

const KEYS: ReadonlyArray<readonly [AmountKey, string]> = [
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
  ["4", "4"],
  ["5", "5"],
  ["6", "6"],
  ["7", "7"],
  ["8", "8"],
  ["9", "9"],
  [".", "Escribir centavos"],
  ["0", "0"],
  ["del", "Borrar"],
];

/**
 * Teclado propio para montos. Son botones, no un campo: el teclado del
 * sistema nunca se abre y la pantalla no hace zoom al capturar.
 */
export function TecladoMontos({
  onKey,
  inCents = false,
}: {
  onKey: (key: AmountKey) => void;
  /** Ya se están escribiendo centavos: la tecla de centavos queda marcada. */
  inCents?: boolean;
}) {
  return (
    <div role="group" aria-label="Teclado de montos" className="grid grid-cols-3 gap-2">
      {KEYS.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-label={label}
          aria-pressed={key === "." ? inCents : undefined}
          onClick={() => onKey(key)}
          className={cx(
            "inline-flex min-h-tecla items-center apaisado:min-h-toque justify-center rounded-radio border-(length:--borde-ancho) text-titular text-tinta relieve relieve-tecla",
            key === "." && inCents ? "border-tinta bg-amarillo-tenue" : "border-borde bg-fondo",
          )}
        >
          {key === "del" ? (
            <Delete className="size-6" strokeWidth={TRAZO} aria-hidden />
          ) : key === "." ? (
            // La tecla dice para qué sirve: no hay que adivinar que el punto abre los centavos.
            <span className="grid justify-items-center leading-none apaisado:flex apaisado:items-baseline apaisado:gap-1">
              <span aria-hidden className="-mt-2 apaisado:mt-0">.</span>
              <span className="text-nota font-extrabold tracking-normal">centavos</span>
            </span>
          ) : (
            key
          )}
        </button>
      ))}
    </div>
  );
}
