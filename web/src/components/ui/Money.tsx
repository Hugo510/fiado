import { cx } from "@/lib/cx";
import { formatCents } from "@/lib/money";

interface MoneyProps {
  readonly cents: number;
  /** `xl` es el monto de la pantalla de cobro; el resto usa el tamaño de lista. */
  readonly size?: "md" | "xl";
  readonly className?: string;
}

/** Monto en pesos, en la fuente monoespaciada de la marca para que se alinee. */
export function Money({ cents, size = "md", className }: MoneyProps) {
  return (
    <span
      className={cx(
        "font-money whitespace-nowrap",
        size === "xl" ? "text-monto-xl" : "text-monto",
        className,
      )}
    >
      {formatCents(cents)}
    </span>
  );
}
