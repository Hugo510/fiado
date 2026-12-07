import { cx } from "@/lib/cx";
import { splitCents } from "@/lib/money";

interface MoneyProps {
  readonly cents: number;
  readonly className?: string;
  /** Centavos más pequeños que los pesos: jerarquía para montos grandes. */
  readonly split?: boolean;
}

/** Monto en pesos con cifras tabulares, para que las columnas no bailen. */
export function Money({ cents, className, split = false }: MoneyProps) {
  const { whole, fraction } = splitCents(cents);
  return (
    <span className={cx("font-money whitespace-nowrap", className)}>
      {whole}
      <span className={split ? "text-[0.55em] font-medium opacity-70" : undefined}>.{fraction}</span>
    </span>
  );
}
