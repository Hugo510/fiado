import type { ReactNode } from "react";
import { cx } from "@/lib/cx";
import { Avatar } from "./Avatar";
import { Money } from "./Money";
import { Debe, PastillaEstado } from "./PastillaEstado";

/** Clases de la fila, para envolverla en un enlace o en un botón. */
export const CLASE_FILA =
  "flex min-h-fila w-full items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde " +
  "bg-fondo py-2 pr-3 pl-2 text-left relieve relieve-sm";

interface Props {
  readonly name: string;
  /** Segunda línea: último movimiento o, si no se conoce, su celular. */
  readonly note?: ReactNode;
  readonly owes: boolean;
  /** Lo que debe este cliente. Sin él se muestra solo la palabra «Debe». */
  readonly balanceCents?: number;
  /** Aviso de su límite de crédito («Cerca del límite»), cuando va arriba del 80 %. */
  readonly limitNote?: string | null;
}

/** Contenido de una fila de cliente: avatar, nombre y cuánto debe o que está al corriente. */
export function FilaCliente({ name, note, owes, balanceCents, limitNote }: Props) {
  return (
    <>
      <Avatar name={name} />
      <span className="grid min-w-0 flex-1">
        {/* El nombre completo se ve en su cuenta. */}
        <span className="line-clamp-2 break-words text-nombre">{name}</span>
        {note && <span className="text-nota text-tinta-suave">{note}</span>}
        {limitNote && (
          <span className="pt-1">
            <PastillaEstado tono="espera">{limitNote}</PastillaEstado>
          </span>
        )}
      </span>
      {owes ? (
        <span className={cx("grid shrink-0 justify-items-end")}>
          {balanceCents !== undefined && <Money cents={balanceCents} />}
          <Debe />
        </span>
      ) : (
        <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
      )}
    </>
  );
}
