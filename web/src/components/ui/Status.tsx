import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

type Tone = "pagado" | "pendiente" | "debe" | "neutral";

const TONES: Record<Tone, string> = {
  pagado: "text-pagado",
  pendiente: "text-pendiente",
  debe: "text-tinta",
  neutral: "text-tinta-suave",
};

/**
 * Estado dicho con una palabra, sin fondo ni recuadro. La palabra es la que
 * informa; el color solo la acompaña. «Pagado» lleva además la palomita.
 */
export function Status({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx("inline-flex items-center gap-2 text-etiqueta whitespace-nowrap", TONES[tone])}>
      {tone === "pagado" && <Check className="size-4 shrink-0" strokeWidth={3} aria-hidden />}
      {children}
    </span>
  );
}
