import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { cx } from "@/lib/cx";

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly error?: string | null;
  readonly ref?: Ref<HTMLInputElement>;
  /** Un botón dentro del campo, a la derecha (mostrar la contraseña). */
  readonly trailing?: ReactNode;
}

/** Campo de texto de la marca. La letra mide 16 px: el teléfono no hace zoom al enfocarlo. */
export const INPUT_CLASS =
  "min-h-buscador w-full min-w-0 rounded-radio border-(length:--borde-ancho) border-borde-fuerte bg-fondo px-4 text-cuerpo text-tinta";

/** Campo de texto con etiqueta visible, ayuda y error asociados para lectores de pantalla. */
export function Field({ label, hint, error, className, id, trailing, ...rest }: FieldProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const describedBy = error ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="grid gap-2">
      <label htmlFor={fieldId} className="text-etiqueta text-tinta">
        {label}
      </label>
      <div className="relative">
        <input
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cx(INPUT_CLASS, trailing ? "pr-14" : undefined, className)}
          {...rest}
        />
        {trailing}
      </div>
      {error ? (
        <p
          id={`${fieldId}-error`}
          role="alert"
          className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
        >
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
