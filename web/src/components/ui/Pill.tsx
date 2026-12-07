import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

type Tone = "amber" | "ok" | "brand" | "neutral" | "danger";

const TONES: Record<Tone, string> = {
  amber: "bg-amber-soft text-amber-ink",
  ok: "bg-ok-soft text-ok",
  brand: "bg-brand-soft text-brand-strong",
  neutral: "bg-surface-2 text-muted",
  danger: "bg-danger-soft text-danger",
};

/** Etiqueta corta de estado. El texto dice el estado; el color solo lo refuerza. */
export function Pill({
  tone = "neutral",
  icon,
  children,
}: {
  tone?: Tone;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap",
        TONES[tone],
      )}
    >
      {icon}
      {children}
    </span>
  );
}
