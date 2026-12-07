import { Delete } from "lucide-react";
import type { AmountKey } from "@/lib/amount";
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
  [".", "Punto decimal"],
  ["0", "0"],
  ["del", "Borrar"],
];

/**
 * Teclado propio para montos. Son botones, no un campo: el teclado del
 * sistema nunca se abre y la pantalla no hace zoom al capturar.
 */
export function TecladoMontos({ onKey }: { onKey: (key: AmountKey) => void }) {
  return (
    <div role="group" aria-label="Teclado de montos" className="grid grid-cols-3 gap-2">
      {KEYS.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-label={label}
          onClick={() => onKey(key)}
          className="inline-flex min-h-tecla items-center apaisado:min-h-toque justify-center rounded-radio border-(length:--borde-ancho) border-borde bg-fondo text-titular text-tinta relieve relieve-tecla"
        >
          {key === "del" ? <Delete className="size-6" strokeWidth={TRAZO} aria-hidden /> : key}
        </button>
      ))}
    </div>
  );
}
