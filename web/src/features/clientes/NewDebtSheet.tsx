"use client";

import { NotebookPen } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { formatCents, parsePesos, sanitizePesosInput } from "@/lib/money";
import type { Customer, Debt } from "@/lib/types";

const QUICK_CONCEPTS = ["Abarrotes", "Refrescos", "Pan", "Tortillas", "Lácteos", "Botanas"];

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  readonly onClose: () => void;
  readonly onRecorded: (debt: Debt) => void;
}

/** Anotar un fiado: el monto manda, y el concepto se elige con un toque. */
export function NewDebtSheet({ open, customer, onClose, onRecorded }: Props) {
  const { api } = useSession();
  const [amount, setAmount] = useState("");
  const [concept, setConcept] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const cents = parsePesos(amount);
  const ready = cents !== null && concept.trim().length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { debt } = await api<{ debt: Debt }>("/api/debts", {
        method: "POST",
        body: { customerId: customer.id, concept, amountCents: cents },
      });
      setAmount("");
      setConcept("");
      onRecorded(debt);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Anotar fiado" description={`A ${customer.name}`}>
      <form onSubmit={submit} className="grid gap-5">
        <label className="grid justify-items-center gap-1 rounded-3xl bg-surface-2 px-4 py-6">
          <span className="text-sm font-semibold text-muted">¿Cuánto se lleva?</span>
          <span className="flex items-baseline justify-center gap-1">
            <span className="font-money text-3xl font-semibold text-muted">$</span>
            <input
              value={amount}
              onChange={(event) => setAmount(sanitizePesosInput(event.target.value))}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              aria-label="Monto en pesos"
              enterKeyHint="next"
              className="font-money w-[7ch] bg-transparent text-center text-5xl font-semibold outline-none"
              style={{ width: `${Math.max(amount.length, 4) + 0.5}ch` }}
            />
          </span>
        </label>

        <div className="grid gap-2">
          <Field
            label="¿Qué se lleva?"
            value={concept}
            onChange={(event) => setConcept(event.target.value)}
            maxLength={80}
            autoComplete="off"
            placeholder="Por ejemplo, despensa de la semana"
            enterKeyHint="done"
          />
          <div className="flex flex-wrap gap-2" role="group" aria-label="Conceptos frecuentes">
            {QUICK_CONCEPTS.map((quick) => (
              <button
                key={quick}
                type="button"
                aria-pressed={concept === quick}
                onClick={() => setConcept(quick)}
                className={cx(
                  "min-h-10 rounded-full px-3.5 text-sm font-semibold transition-colors duration-150",
                  concept === quick
                    ? "bg-brand text-on-brand"
                    : "border border-line bg-surface text-muted hover:text-ink",
                )}
              >
                {quick}
              </button>
            ))}
          </div>
        </div>

        <ErrorNote error={error} />
        <Button
          type="submit"
          size="lg"
          block
          busy={busy}
          disabled={!ready}
          icon={<NotebookPen className="size-5" aria-hidden />}
        >
          {cents ? `Anotar ${formatCents(cents)}` : "Anotar fiado"}
        </Button>
      </form>
    </Sheet>
  );
}
