"use client";

import { useState } from "react";
import { BotonSecundario, CLASE_ENLACE } from "@/components/ui/botones";
import { EmptyState, ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { ApiError, apiFetch } from "@/lib/api";
import { DISPUTE_REASONS, disputeOutcomeLabel, disputeReasonLabel } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import { dayOfMonth } from "@/lib/time";
import type { DisputeReason, PublicDebt } from "@/lib/types";

interface Props {
  readonly token: string;
  readonly debts: readonly PublicDebt[];
  /** Lo que suman sus notas en duda. */
  readonly disputedCents: number;
  /** Algo cambió: la cuenta se vuelve a leer. */
  readonly onChanged: () => Promise<unknown>;
  readonly onInvalidLink: () => void;
}

/**
 * «Tus notas» en Mi cuenta. El cliente puede decir que no reconoce una nota:
 * queda en duda, la tienda recibe el aviso y esa nota no entra en ningún cobro
 * hasta que la revisen. Mientras no la resuelvan, puede quitar la duda.
 */
export function OwnDebts({ token, debts, disputedCents, onChanged, onInvalidLink }: Props) {
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ debtId: string; error: unknown } | null>(null);
  const [notice, setNotice] = useState("");

  const send = async (debt: PublicDebt, reason: DisputeReason | null) => {
    if (busy) return;
    setBusy(debt.id);
    setFailure(null);
    setNotice("");
    try {
      await apiFetch(`/public/debts/${encodeURIComponent(debt.id)}/dispute`, {
        token,
        ...(reason ? { method: "POST", body: { reason } } : { method: "DELETE" }),
      });
      setAsking(null);
      setNotice(
        reason
          ? `Tu nota de ${debt.concept} quedó en duda.`
          : `Quitaste la duda de tu nota de ${debt.concept}.`,
      );
      await onChanged();
    } catch (error) {
      if (error instanceof ApiError && error.code === "LINK_INVALID") {
        onInvalidLink();
        return;
      }
      setFailure({ debtId: debt.id, error });
      // Otra pantalla pudo cambiar la nota: se muestra como está ahora.
      if (error instanceof ApiError && error.status === 409) void onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="tus-notas" className="grid gap-2">
      <h2 id="tus-notas" className="text-etiqueta text-tinta-suave">
        Tus notas
      </h2>
      {disputedCents > 0 && (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
          En duda: {formatCents(disputedCents)}. No entra en tus pagos mientras la tienda lo revisa.
        </p>
      )}
      <p role="status" className="text-nota text-tinta-suave empty:hidden">
        {notice}
      </p>
      {debts.length === 0 ? (
        <EmptyState title="No tienes notas por pagar">
          Cuando te fíen algo en la tienda, aparecerá aquí.
        </EmptyState>
      ) : (
        <ul className="grid gap-2">
          {debts.map((debt) => {
            const inDispute = debt.dispute?.open === true;
            const outcome = disputeOutcomeLabel(debt.dispute?.resolution ?? null);
            const canDispute = !inDispute && !outcome && !debt.inCharge;
            return (
              <li
                key={debt.id}
                className="grid justify-items-start gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3"
              >
                <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="grid min-w-32 flex-1">
                    <span className="text-nombre break-words">{debt.concept}</span>
                    <span className="text-nota text-tinta-suave">{dayOfMonth(debt.createdAt)}</span>
                  </span>
                  <span className="grid justify-items-end">
                    <Money cents={debt.amountCents} />
                    {debt.remainingCents < debt.amountCents && (
                      <span className="text-nota font-extrabold text-paprika">
                        Faltan {formatCents(debt.remainingCents)}
                      </span>
                    )}
                  </span>
                </span>

                {inDispute && (
                  <>
                    <PastillaEstado tono="espera">
                      En duda · {disputeReasonLabel(debt.dispute?.reason ?? null)}
                    </PastillaEstado>
                    <p className="text-nota text-tinta-suave">
                      Ya avisamos a la tienda. Esta nota no entra en tus pagos mientras la revisan.
                    </p>
                  </>
                )}
                {outcome && <PastillaEstado tono="neutral">{outcome}</PastillaEstado>}
                {!inDispute && debt.inCharge && (
                  <p className="text-nota text-tinta-suave">Está en un cobro en curso.</p>
                )}

                {failure?.debtId === debt.id && <ErrorNote error={failure.error} />}

                {inDispute && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void send(debt, null)}
                    aria-label={`Quitar la duda de la nota ${debt.concept}`}
                    className={CLASE_ENLACE}
                  >
                    Quitar la duda
                  </button>
                )}
                {canDispute && asking !== debt.id && (
                  <button
                    type="button"
                    onClick={() => {
                      setFailure(null);
                      setAsking(debt.id);
                    }}
                    aria-label={`No la reconozco: nota ${debt.concept}`}
                    className={CLASE_ENLACE}
                  >
                    No la reconozco
                  </button>
                )}
                {canDispute && asking === debt.id && (
                  <div
                    role="group"
                    aria-label={`¿Por qué no reconoces la nota ${debt.concept}?`}
                    className="grid w-full animate-fade gap-2"
                  >
                    <p className="text-etiqueta">¿Por qué no la reconoces?</p>
                    {DISPUTE_REASONS.map((reason) => (
                      <BotonSecundario
                        key={reason}
                        disabled={busy !== null}
                        onClick={() => void send(debt, reason)}
                      >
                        {disputeReasonLabel(reason)}
                      </BotonSecundario>
                    ))}
                    <button
                      type="button"
                      onClick={() => setAsking(null)}
                      className={`${CLASE_ENLACE} justify-self-start`}
                    >
                      No, regresar
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
