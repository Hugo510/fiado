"use client";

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
      <form onSubmit={submit} className="grid gap-4">
        <label className="grid gap-2">
          <span className="text-etiqueta">¿Cuánto se lleva?</span>
          <span className="flex min-h-toque items-center gap-2 rounded-radio border border-renglon-fuerte bg-superficie px-4 py-2 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-paprika">
            <span className="font-money text-monto-xl text-tinta-suave">$</span>
            <input
              value={amount}
              onChange={(event) => setAmount(sanitizePesosInput(event.target.value))}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              aria-label="Monto en pesos"
              size={1}
              enterKeyHint="next"
              className="font-money min-w-0 flex-1 bg-transparent text-monto-xl outline-none"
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
                  "min-h-toque rounded-radio border px-4 text-etiqueta",
                  concept === quick
                    ? "border-2 border-tinta text-tinta"
                    : "border-renglon-fuerte font-normal text-tinta-suave",
                )}
              >
                {quick}
              </button>
            ))}
          </div>
        </div>

        <ErrorNote error={error} />
        {!ready && (
          <p className="text-nota text-tinta-suave">
            {cents === null ? "Escribe el monto para poder anotarlo." : "Di qué se lleva para poder anotarlo."}
          </p>
        )}
        <Button
          type="submit"
          block
          busy={busy}
          disabled={!ready}
        >
          {cents ? `Anotar ${formatCents(cents)}` : "Anotar fiado"}
        </Button>
      </form>
    </Sheet>
  );
}
