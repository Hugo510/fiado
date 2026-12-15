"use client";

import { UserPlus } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { BotonPrincipal, BotonSecundario, TRAZO } from "@/components/ui/botones";
import { requestAddCustomer } from "@/lib/addCustomer";
import { ApiError } from "@/lib/api";

export const EXAMPLE_PHONE_MESSAGE =
  "Es un cliente de ejemplo con número ficticio. Para probar el cobro al celular, agrégate como cliente con tu propio número.";

/** El servidor rechazó la solicitud al celular por ser un cliente de ejemplo. */
export function isExamplePhoneError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "EXAMPLE_PHONE";
}

interface Props {
  /** Cierra la hoja desde la que se pidió el cobro, antes de ir a agregar al cliente. */
  readonly onAdd: () => void;
  readonly onBack: () => void;
}

/**
 * En lugar de confirmar el celular: a un cliente de ejemplo de la siembra no se
 * le manda ninguna solicitud. El servidor tiene el mismo candado.
 */
export function ExamplePhoneNotice({ onAdd, onBack }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const message = useRef<HTMLParagraphElement>(null);
  // El botón que abrió este aviso ya no está: el foco pasa al mensaje.
  useEffect(() => message.current?.focus(), []);

  const add = () => {
    onAdd();
    requestAddCustomer();
    if (pathname !== "/") router.push("/");
  };

  return (
    <div className="flex flex-1 flex-col gap-3" data-paso="cliente-de-ejemplo">
      <p
        ref={message}
        tabIndex={-1}
        role="status"
        className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta outline-none"
      >
        {EXAMPLE_PHONE_MESSAGE}
      </p>
      <span className="flex-1" aria-hidden />
      <BotonPrincipal
        onClick={add}
        icon={<UserPlus className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
      >
        Agregar cliente
      </BotonPrincipal>
      <BotonSecundario onClick={onBack}>Regresar</BotonSecundario>
    </div>
  );
}
