"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { ErrorNote } from "@/components/ui/Feedback";
import { INPUT_CLASS } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { formatCents } from "@/lib/money";
import type { ExceptionCase } from "@/lib/types";
import { reasonText } from "./reasons";

const QUICK_NOTES = [
  "Devolví el pago al cliente",
  "Lo anoté a mano en su cuenta",
  "No era de este negocio",
];
const NOTE_MAX = 280;

interface Props {
  /** El caso a resolver; `null` cierra la hoja. */
  readonly item: ExceptionCase | null;
  readonly onClose: () => void;
  readonly onResolved: () => void;
}

/** Cerrar un caso: no mueve dinero, solo deja constancia de lo que se hizo. */
export function ResolveSheet({ item, onClose, onResolved }: Props) {
  const { api } = useSession();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ready = note.trim().length >= 3;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!item || !ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/exceptions/${encodeURIComponent(item.id)}/resolve`, {
        method: "POST",
        body: { note },
      });
      setNote("");
      onResolved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const text = item ? reasonText(item.reason) : null;
  return (
    <Sheet
      open={item !== null}
      onClose={onClose}
      title="Resolver caso"
      description={
        item && text
          ? `${text.title}${item.amountCents !== null ? ` de ${formatCents(item.amountCents)}` : ""}`
          : undefined
      }
    >
      <form onSubmit={submit} className="grid gap-4">
        {text && <p className="text-nota">{text.explanation}</p>}

        <div className="grid gap-2">
          <label htmlFor={noteId} className="text-etiqueta">
            ¿Qué hiciste con este caso?
          </label>
          <textarea
            id={noteId}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={NOTE_MAX}
            rows={3}
            placeholder="Por ejemplo, devolví el pago en efectivo"
            className={cx(INPUT_CLASS, "py-2")}
          />
          <div className="flex flex-wrap gap-2" role="group" aria-label="Notas frecuentes">
            {QUICK_NOTES.map((quick) => (
              <button
                key={quick}
                type="button"
                aria-pressed={note === quick}
                onClick={() => setNote(quick)}
                className={cx(
                  "min-h-toque rounded-radio border px-4 text-left text-etiqueta",
                  note === quick
                    ? "border-2 border-tinta text-tinta"
                    : "border-renglon-fuerte font-normal text-tinta-suave",
                )}
              >
                {quick}
              </button>
            ))}
          </div>
        </div>

        <p className="text-nota text-tinta-suave">
          Resolver no mueve dinero ni cambia las notas del cliente. Solo cierra el caso con tu nota.
        </p>
        <ErrorNote error={error} />
        {!ready && (
          <p className="text-nota text-tinta-suave">Escribe la nota para poder cerrar el caso.</p>
        )}
        <Button type="submit" block busy={busy} disabled={!ready}>
          Marcar como resuelto
        </Button>
      </form>
    </Sheet>
  );
}
