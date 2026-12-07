import { useId, type InputHTMLAttributes } from "react";
import { cx } from "@/lib/cx";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | null;
}

export const INPUT_CLASS =
  "min-h-toque w-full min-w-0 rounded-radio border border-renglon-fuerte bg-superficie px-4 text-cuerpo text-tinta";

/** Campo de texto con etiqueta visible, ayuda y error asociados para lectores de pantalla. */
export function Field({ label, hint, error, className, id, ...rest }: FieldProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const describedBy = error ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="grid gap-2">
      <label htmlFor={fieldId} className="text-etiqueta text-tinta">
        {label}
      </label>
      <input
        id={fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cx(INPUT_CLASS, className)}
        {...rest}
      />
      {error ? (
        <p id={`${fieldId}-error`} role="alert" className="text-etiqueta text-tinta">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${fieldId}-hint`} className="text-nota text-tinta-suave">
            {hint}
          </p>
        )
      )}
    </div>
  );
}
