"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { TRAZO } from "./botones";
import { Field } from "./Field";

type Props = Omit<ComponentProps<typeof Field>, "type" | "trailing">;

/**
 * Campo de contraseña con botón para verla. El campo nace como `password`,
 * para que el navegador y los gestores de contraseñas lo reconozcan; al
 * mostrarla cambia a texto sin perder el foco ni lo escrito.
 */
export function PasswordField(props: Props) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <Field
      {...props}
      type={visible ? "text" : "password"}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      trailing={
        <button
          type="button"
          aria-label="Mostrar contraseña"
          aria-pressed={visible}
          title={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
          onClick={() => setVisible((current) => !current)}
          className="absolute inset-y-0 right-0 inline-flex w-toque min-w-12 items-center justify-center rounded-radio text-tinta"
        >
          <Icon className="size-6" strokeWidth={TRAZO} aria-hidden />
        </button>
      }
    />
  );
}
