import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

type Tono = "corriente" | "espera" | "neutral";

const TONOS: Record<Tono, string> = {
  corriente: "bg-verde-tenue text-verde",
  espera: "bg-amarillo-tenue text-tinta",
  neutral: "bg-fondo-hundido text-tinta-suave",
};

/**
 * Estado dicho con su palabra dentro de una pastilla. El color acompaña, nunca
 * informa solo; «al corriente» y «pagado» llevan además la palomita.
 */
export function PastillaEstado({ tono = "neutral", children }: { tono?: Tono; children: ReactNode }) {
  return (
    <span
      className={cx(
        "inline-flex min-h-7 items-center gap-1 rounded-total px-3 text-nota font-extrabold whitespace-nowrap",
        TONOS[tono],
      )}
    >
      {tono === "corriente" && <Check className="size-3.5 shrink-0" strokeWidth={4} aria-hidden />}
      {children}
    </span>
  );
}

/** «Debe» bajo un monto o junto a un nombre: palabra en paprika, sin pastilla. */
export function Debe({ children = "Debe" }: { children?: ReactNode }) {
  return <span className="text-nota font-extrabold text-paprika">{children}</span>;
}
