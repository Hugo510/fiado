import { cx } from "@/lib/cx";

/** El folio de un comprobante: siempre en un solo renglón, nunca partido en el guion. */
export function Folio({ children, className }: { children: string; className?: string }) {
  return <span className={cx("whitespace-nowrap", className)}>{children}</span>;
}
