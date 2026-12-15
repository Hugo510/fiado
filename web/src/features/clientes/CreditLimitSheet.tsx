"use client";

import { useState, type FormEvent } from "react";
import { BotonPrincipal, BotonSecundario } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents, parsePesos, sanitizePesosInput } from "@/lib/money";
import type { Customer } from "@/lib/types";

const MAX_LIMIT_CENTS = 10_000_000;

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  readonly onClose: () => void;
  readonly onSaved: (customer: Customer) => void;
}

/** La dueña fija, cambia o quita hasta cuánto se le fía a un cliente. */
export function CreditLimitSheet({ open, customer, onClose, onSaved }: Props) {
  const { api } = useSession();
  const current = customer.creditLimitCents ?? null;
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const text = typed ?? (current === null ? "" : (current / 100).toFixed(2));
  const cents = parsePesos(text);
  const invalid = cents === null || cents < 100 || cents > MAX_LIMIT_CENTS;
  const first = customer.name.split(" ")[0];

  const close = () => {
    setTyped(null);
    setError(null);
    onClose();
  };
  const save = async (limit: number | null) => {
    if (busy) return;
    setBusy(limit === null ? "remove" : "save");
    setError(null);
    try {
      const saved = await api<{ customer: Customer }>(
        `/api/customers/${encodeURIComponent(customer.id)}/credit-limit`,
        { method: "PUT", body: { creditLimitCents: limit } },
      );
      setTyped(null);
      onSaved(saved.customer);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid && cents !== null) void save(cents);
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      title={`Límite de crédito de ${first}`}
      description="Hasta cuánto se le puede fiar. Nadie podrá anotarle una nota que lo pase."
    >
      <form onSubmit={submit} noValidate className="grid gap-3">
        <Field
          label="Límite, en pesos"
          hint={
            customer.balanceCents > 0
              ? `Hoy debe ${formatCents(customer.balanceCents)}.`
              : "Hoy no debe nada."
          }
          error={text !== "" && invalid ? "Escribe un monto de $1.00 a $100,000.00." : null}
          value={text}
          onChange={(event) => setTyped(sanitizePesosInput(event.target.value))}
          inputMode="decimal"
          autoComplete="off"
          maxLength={10}
          enterKeyHint="done"
        />
        {!invalid && cents !== null && cents < customer.balanceCents && (
          <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
            Ya debe más que eso: no se le podrá fiar hasta que pague.
          </p>
        )}
        <ErrorNote error={error} />
        <BotonPrincipal type="submit" busy={busy === "save"} disabled={invalid || cents === current}>
          {invalid || cents === null ? "Guardar el límite" : `Guardar límite de ${formatCents(cents)}`}
        </BotonPrincipal>
        {current !== null && (
          <BotonSecundario busy={busy === "remove"} onClick={() => void save(null)}>
            Quitar el límite
          </BotonSecundario>
        )}
      </form>
    </Sheet>
  );
}
