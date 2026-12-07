import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";

/** `primary` es la acción de la pantalla: solo debe haber uno a la vista. */
type Variant = "primary" | "secondary" | "ghost";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: Variant;
  readonly busy?: boolean;
  readonly icon?: ReactNode;
  readonly block?: boolean;
}

export const BUTTON_BASE =
  "inline-flex min-h-toque items-center justify-center gap-2 rounded-radio px-4 text-etiqueta " +
  "transition-[transform,opacity] duration-150 ease-out active:scale-[0.97] " +
  "disabled:pointer-events-none disabled:opacity-50";

export const BUTTON_VARIANTS: Record<Variant, string> = {
  primary: "bg-paprika text-sobre-paprika",
  secondary: "border border-renglon-fuerte bg-superficie text-tinta",
  ghost: "text-paprika",
};

/** Botón con objetivo táctil de al menos 48 px y estado de espera. */
export function Button({
  variant = "primary",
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
      className={cx(BUTTON_BASE, BUTTON_VARIANTS[variant], block && "w-full", className)}
      {...rest}
    >
      {busy ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}
