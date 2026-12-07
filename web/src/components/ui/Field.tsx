import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "@/lib/cx";

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "prefix"> {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | null;
  readonly prefix?: ReactNode;
}

/** Campo de texto con etiqueta visible, ayuda y error asociados para lectores de pantalla. */
export function Field({ label, hint, error, prefix, className, id, ...rest }: FieldProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const describedBy = error ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={fieldId} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <div
        className={cx(
          "flex min-h-13 items-center gap-2 rounded-2xl border bg-surface px-4 transition-colors",
          "focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/15",
          error ? "border-danger" : "border-line",
        )}
      >
        {prefix && <span className="text-muted">{prefix}</span>}
        <input
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cx(
            "min-w-0 flex-1 bg-transparent py-3 text-[1.05rem] outline-none",
            className,
          )}
          {...rest}
        />
      </div>
      {error ? (
        <p id={`${fieldId}-error`} role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${fieldId}-hint`} className="text-sm text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}
