import { cx } from "@/lib/cx";
import { splitCents } from "@/lib/money";

interface MoneyProps {
  readonly cents: number;
  /** `cifra` en listas, `grande` para totales y `xl` al anotar. */
  readonly size?: "cifra" | "grande" | "xl";
  /** Sobre blanco: el signo de pesos en paprika y los centavos en tinta suave. */
  readonly acento?: boolean;
  readonly className?: string;
}

const SIZES = { cifra: "text-cifra", grande: "text-cifra-grande", xl: "text-cifra-xl" } as const;

/**
 * Monto en pesos con cifras tabulares. Los centavos van a la mitad del tamaño;
 * en listas se quedan en 13 px, el mínimo de la marca.
 */
export function Money({ cents, size = "cifra", acento = false, className }: MoneyProps) {
  const { whole, fraction } = splitCents(cents);
  const digits = whole.replace(/^\$/, "");
  return (
    <span className={cx("whitespace-nowrap", SIZES[size], className)}>
      <span className={cx(acento && "text-paprika")}>$</span>
      {digits}
      <span
        className={cx(
          "tracking-normal",
          size === "cifra" ? "text-[0.65em]" : "text-[0.5em]",
          acento && "text-tinta-suave",
        )}
      >
        .{fraction}
      </span>
    </span>
  );
}
