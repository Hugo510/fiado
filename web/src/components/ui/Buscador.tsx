import { Search } from "lucide-react";
import type { InputHTMLAttributes } from "react";
import { TRAZO } from "./botones";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** Qué hace el campo, para lectores de pantalla: no lleva etiqueta visible. */
  readonly label: string;
}

/** Busca en la libreta y también anota de prisa: «lupita 45 pan». */
export function Buscador({ label, ...rest }: Props) {
  return (
    <label className="flex min-h-buscador items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde-fuerte bg-fondo-hundido px-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-tinta">
      <Search className="size-5 shrink-0 text-tinta-suave" strokeWidth={TRAZO} aria-hidden />
      <input
        type="search"
        aria-label={label}
        enterKeyHint="search"
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent py-2 text-cuerpo text-tinta outline-none"
        {...rest}
      />
    </label>
  );
}
