"use client";

import { useState } from "react";
import { BotonPrincipal, BotonSecundario } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents } from "@/lib/money";
import type { Debt } from "@/lib/types";

interface Props {
  /** La nota a cerrar; `null` cierra la hoja. */
  readonly debt: Debt | null;
  readonly onClose: () => void;
  readonly onSettled: () => void;
}

/**
 * «Se pagó por fuera»: cierra lo que falta de una nota sin que sea un pago.
 * Es una acción secundaria de la nota; nunca aparece en la pantalla de cobro.
 */
export function SettleOutsideSheet({ debt, onClose, onSettled }: Props) {
  const { api } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const settle = async () => {
    if (!debt || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/debts/${encodeURIComponent(debt.id)}/settle-outside`, {
        method: "POST",
        body: {},
      });
      onSettled();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={debt !== null}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title="¿Se pagó por fuera?"
      description="La nota se cierra sin cobro de CoDi. No es un pago: no genera comprobante ni cuenta como cobrado. Queda anotado quién la cerró y cuándo. No se puede deshacer."
    >
      {debt && (
        <div className="grid gap-3">
          <dl className="grid gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3">
            <div className="flex flex-wrap items-center gap-3">
              <dt className="min-w-32 flex-1 text-nombre break-words">{debt.concept}</dt>
              <dd>
                <Money cents={debt.amountCents} />
              </dd>
            </div>
            {debt.paidCents > 0 && (
              <div className="flex flex-wrap items-center gap-3 text-tinta-suave">
                <dt className="min-w-32 flex-1">Ya pagó con CoDi</dt>
                <dd>
                  <Money cents={debt.paidCents} />
                </dd>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <dt className="min-w-32 flex-1">Se cierra por fuera</dt>
              <dd>
                <Money acento cents={debt.remainingCents} />
              </dd>
            </div>
          </dl>
          <ErrorNote error={error} />
          <BotonPrincipal busy={busy} onClick={() => void settle()}>
            Cerrar la nota: {formatCents(debt.remainingCents)} por fuera
          </BotonPrincipal>
          <BotonSecundario onClick={onClose}>Conservar la nota</BotonSecundario>
        </div>
      )}
    </Sheet>
  );
}
