"use client";

import { useState } from "react";
import { BotonPrincipal, BotonSecundario } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { disputeReasonLabel } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import type { Debt, DisputeResolution } from "@/lib/types";

interface Props {
  /** La nota en duda; `null` cierra la hoja. */
  readonly debt: Debt | null;
  readonly firstName: string;
  readonly onClose: () => void;
  readonly onResolved: (resolution: DisputeResolution) => void;
}

type Closing = Exclude<DisputeResolution, "KEPT">;

/** Lo que cada cierre hace, dicho antes de hacerlo. Ninguno se puede deshacer. */
const CLOSING: Record<Closing, { title: string; explanation: string }> = {
  CANCELLED: {
    title: "¿Cancelar esta nota?",
    explanation: "Deja de contar en lo que debe el cliente. No se puede deshacer.",
  },
  FORGIVEN: {
    title: "¿Perdonar lo que falta?",
    explanation:
      "La nota se cierra y lo que falta deja de contar en lo que debe. No cuenta como cobrado y no se puede deshacer.",
  },
  SETTLED_OUTSIDE: {
    title: "¿Se pagó por fuera?",
    explanation:
      "La nota se cierra sin cobro de CoDi. No es un pago: no genera comprobante ni cuenta como cobrado. Queda anotado quién la cerró y cuándo. No se puede deshacer.",
  },
};

/**
 * Resolver una nota en duda. «Sí es suya» la deja abierta y vuelve a ser
 * cobrable; los otros caminos la cierran y piden confirmar. Cancelar o
 * perdonar es solo del dueño.
 */
export function ResolveDisputeSheet({ debt, firstName, onClose, onResolved }: Props) {
  return (
    <Sheet open={debt !== null} onClose={onClose} title="Nota en duda">
      {debt && (
        <Resolve
          key={debt.id}
          debt={debt}
          firstName={firstName}
          onClose={onClose}
          onResolved={onResolved}
        />
      )}
    </Sheet>
  );
}

function Resolve({ debt, firstName, onClose, onResolved }: Props & { debt: Debt }) {
  const { api, isOwner } = useSession();
  const [confirming, setConfirming] = useState<Closing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const remaining = formatCents(debt.remainingCents);
  const ownerClosing: Closing = debt.paidCents > 0 ? "FORGIVEN" : "CANCELLED";

  const resolve = async (resolution: DisputeResolution) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/debts/${encodeURIComponent(debt.id)}/dispute/resolve`, {
        method: "POST",
        body: { resolution },
      });
      onResolved(resolution);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const note = (
    <dl className="grid gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3">
      <div className="flex flex-wrap items-center gap-3">
        <dt className="min-w-32 flex-1 text-nombre break-words">{debt.concept}</dt>
        <dd>
          <Money cents={debt.amountCents} />
        </dd>
      </div>
      {debt.paidCents > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-tinta-suave">
            <dt className="min-w-32 flex-1">Ya pagó</dt>
            <dd>
              <Money cents={debt.paidCents} />
            </dd>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <dt className="min-w-32 flex-1">Falta</dt>
            <dd>
              <Money acento cents={debt.remainingCents} />
            </dd>
          </div>
        </>
      )}
    </dl>
  );

  if (confirming) {
    const { title, explanation } = CLOSING[confirming];
    return (
      <div className="grid gap-3 pb-5">
        <h3 className="text-subtitulo">{title}</h3>
        <p className="text-tinta-suave">{explanation}</p>
        {note}
        <ErrorNote error={error} />
        <BotonPrincipal busy={busy} onClick={() => void resolve(confirming)}>
          {confirming === "CANCELLED"
            ? `Cancelar la nota de ${formatCents(debt.amountCents)}`
            : confirming === "FORGIVEN"
              ? `Perdonar ${remaining}`
              : `Cerrar la nota: ${remaining} por fuera`}
        </BotonPrincipal>
        <BotonSecundario
          disabled={busy}
          onClick={() => {
            setError(null);
            setConfirming(null);
          }}
        >
          Volver
        </BotonSecundario>
      </div>
    );
  }

  return (
    <div className="grid gap-3 pb-5">
      <p>
        {firstName} dijo desde su celular que no reconoce esta nota:{" "}
        <strong>{disputeReasonLabel(debt.dispute?.reason ?? null, "store").toLowerCase()}</strong>.
        Mientras esté en duda no entra en ningún cobro.
      </p>
      {note}
      <ErrorNote error={error} />
      <BotonPrincipal busy={busy} onClick={() => void resolve("KEPT")}>
        Sí es suya: mantener la nota
      </BotonPrincipal>
      {isOwner ? (
        <BotonSecundario disabled={busy} onClick={() => setConfirming(ownerClosing)}>
          {ownerClosing === "CANCELLED" ? "Cancelar la nota" : `Perdonar lo que falta (${remaining})`}
        </BotonSecundario>
      ) : (
        <p className="text-nota text-tinta-suave">
          Cancelar la nota o perdonar lo que falta solo puede hacerlo el dueño.
        </p>
      )}
      <BotonSecundario disabled={busy} onClick={() => setConfirming("SETTLED_OUTSIDE")}>
        Se pagó por fuera
      </BotonSecundario>
      <BotonSecundario disabled={busy} onClick={onClose}>
        Dejarla en duda por ahora
      </BotonSecundario>
    </div>
  );
}
