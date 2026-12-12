import { cx } from "@/lib/cx";
import { splitCents } from "@/lib/money";

interface MoneyProps {
  readonly cents: number;
  /** `cifra` en listas, `grande` para totales y `xl` al anotar. */
  readonly size?: "cifra" | "grande" | "xl";
  /** Sobre blanco: el signo de pesos en paprika y los centavos en tinta suave. */
  readonly acento?: boolean;
  /** Un total `grande` baja de tamaño cuando la cifra es larga, para caber en su tarjeta. */
  readonly ajustar?: boolean;
  readonly className?: string;
}

const SIZES = { cifra: "text-cifra", grande: "text-cifra-grande", xl: "text-cifra-xl" } as const;

/** «13,484» ya son seis caracteres: desde ahí la cifra grande no cabe junto al sol. */
function fittedSize(length: number): string {
  if (length >= 9) return "text-cifra-chica";
  if (length >= 6) return "text-cifra-media";
  return SIZES.grande;
}

/**
 * Monto en pesos con cifras tabulares. Los centavos van a la mitad del tamaño;
 * en listas se quedan en 13 px, el mínimo de la marca.
 */
export function Money({
  cents,
  size = "cifra",
  acento = false,
  ajustar = false,
  className,
}: MoneyProps) {
  const { whole, fraction } = splitCents(cents);
  const digits = whole.replace(/^\$/, "");
  const grande = size !== "cifra";
  const clase = ajustar && size === "grande" ? fittedSize(digits.length) : SIZES[size];
  return (
    <span className={cx("whitespace-nowrap", clase, className)}>
      <span className={cx(acento && "text-paprika")}>$</span>
      {digits}
      <span
        className={cx(
          "tracking-normal",
          grande ? "text-[0.5em]" : "text-[max(0.65em,0.8125rem)]",
          acento && "text-tinta-suave",
        )}
      >
        .{fraction}
      </span>
    </span>
  );
}
