import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "amber";
type Size = "md" | "lg";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: Variant;
  readonly size?: Size;
  readonly busy?: boolean;
  readonly icon?: ReactNode;
  readonly block?: boolean;
}

const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand text-on-brand shadow-card hover:bg-brand-strong",
  secondary: "bg-surface text-ink border border-line hover:bg-surface-2",
  ghost: "text-brand hover:bg-brand-soft",
  danger: "bg-danger-soft text-danger hover:brightness-95",
  amber: "bg-amber text-[#3b2503] shadow-card hover:brightness-105",
};

const SIZES: Record<Size, string> = {
  md: "min-h-12 px-4 text-[0.95rem]",
  lg: "min-h-14 px-6 text-[1.05rem]",
};

/** Botón con objetivo táctil de al menos 48 px y estado de espera. */
export function Button({
  variant = "primary",
  size = "md",
  busy = false,
  icon,
  block = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-2xl font-semibold",
        "transition-[transform,background-color,filter,opacity] duration-150 ease-out",
        "active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        block && "w-full",
        className,
      )}
      {...rest}
    >
      {busy ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}
