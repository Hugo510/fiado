"use client";

import { Smartphone } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { BotonPrincipal, BotonSecundario, TRAZO } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { TarjetaCodigo } from "@/components/ui/TarjetaCodigo";
import { formatCents } from "@/lib/money";
import { pushDestination } from "@/lib/phone";
import type { Customer } from "@/lib/types";

interface Props {
  readonly customer: Customer;
  readonly amountCents: number;
  readonly busy: boolean;
  readonly error?: unknown;
  /** Aviso extra bajo la pregunta (la demostración solo manda a celulares autorizados). */
  readonly note?: ReactNode;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}

/**
 * Antes de mandar un cobro al celular: la solicitud viaja por la red real de
 * CoDi y un número mal capturado es el celular de otra persona. El dueño
 * confirma con el número completo; el empleado, que solo ve la terminación,
 * confirma con los últimos 4 dígitos.
 */
export function ConfirmPhone({ customer, amountCents, busy, error, note, onConfirm, onBack }: Props) {
  const heading = useRef<HTMLParagraphElement>(null);
  const first = customer.name.split(" ")[0];
  const { full, lastFour } = pushDestination(customer);

  // El botón que abrió este paso ya no está: el foco pasa a la pregunta.
  useEffect(() => heading.current?.focus(), []);

  return (
    <div className="flex flex-1 flex-col gap-3" data-paso="confirmar-celular">
      <TarjetaCodigo etiqueta={`Cobro de ${formatCents(amountCents)}`}>
        <p ref={heading} tabIndex={-1} className="grid justify-items-center gap-1 text-center outline-none">
          <span className="text-etiqueta text-tinta-suave">
            {full ? "Se enviará a" : "Se enviará al celular que termina en"}
          </span>
          <span className="text-titular break-words text-tinta">{full ?? lastFour}</span>
          <span className="pt-1 text-subtitulo">
            {full ? `¿Es el celular de ${first}?` : `¿Es el de ${first}?`}
          </span>
        </p>
      </TarjetaCodigo>
      <p className="text-nota text-tinta-suave">
        {full
          ? `La solicitud le llega a ese número por CoDi. Si no es el de ${first}, la recibe otra persona.`
          : `Pregúntale a ${first} los últimos 4 dígitos de su celular. Si no coinciden, la solicitud le llegaría a otra persona: cobra con código.`}
      </p>
      {note}

      <span className="flex-1" aria-hidden />

      <ErrorNote error={error} />
      <BotonPrincipal
        busy={busy}
        onClick={onConfirm}
        icon={<Smartphone className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
      >
        Sí, mandar el cobro
      </BotonPrincipal>
      <BotonSecundario disabled={busy} onClick={onBack}>
        No, regresar
      </BotonSecundario>
    </div>
  );
}
