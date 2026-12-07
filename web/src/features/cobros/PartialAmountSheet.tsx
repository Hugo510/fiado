"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import { BotonPrincipal } from "@/components/ui/botones";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { TecladoMontos } from "@/components/ui/TecladoMontos";
import { useSession } from "@/features/sesion/SessionProvider";
import { amountKeyFromKeyboard, displayAmount, pressAmountKey, type AmountKey } from "@/lib/amount";
import { formatCents, parsePesos } from "@/lib/money";
import { DEFAULT_MIN_PARTIAL_CENTS, partialAmountProblem } from "@/lib/partial";
import type { Customer } from "@/lib/types";

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  readonly onClose: () => void;
  /** La cantidad ya validada contra el mínimo y lo disponible. */
  readonly onAmount: (amountCents: number) => void;
}

/** «Solo una parte»: cuánto paga hoy el cliente, con el teclado propio. */
export function PartialAmountSheet({ open, customer, onClose, onAmount }: Props) {
  const { me } = useSession();
  const [buffer, setBuffer] = useState("");

  const minimum = me?.store.minPartialCents ?? DEFAULT_MIN_PARTIAL_CENTS;
  const available = customer.availableCents;
  const cents = parsePesos(buffer);
  const problem = partialAmountProblem(cents, available, minimum);
  const explanation =
    problem === "EMPTY"
      ? "Marca cuánto paga con el teclado."
      : problem === "ABOVE_AVAILABLE"
        ? `Es más de lo que se le puede cobrar ahora: ${formatCents(available)}.`
        : problem === "BELOW_MINIMUM"
          ? `El abono mínimo es de ${formatCents(minimum)}.`
          : null;
  const shown = displayAmount(buffer);
  const first = customer.name.split(" ")[0];
  // La cifra se achica cuando crece el monto, para que nunca se corte.
  const amountSize = shown.whole.length <= 3 ? 21 : shown.whole.length <= 5 ? 16 : 13;

  const close = () => {
    setBuffer("");
    onClose();
  };
  const press = (key: AmountKey) => setBuffer((current) => pressAmountKey(current, key));
  // Con teclado físico se escribe igual, sin enfocar ningún campo.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = amountKeyFromKeyboard(event.key);
    if (!key) return;
    event.preventDefault();
    press(key);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (problem !== null || cents === null) return;
    setBuffer("");
    onAmount(cents);
  };

  return (
    <Sheet open={open} onClose={close} title={`Cobrar una parte a ${first}`} fill onKeyDown={onKeyDown}>
      <form
        onSubmit={submit}
        noValidate
        className="flex flex-1 flex-col apaisado:grid apaisado:grid-cols-2 apaisado:items-center apaisado:gap-x-5"
      >
        <div className="@container flex flex-1 flex-col items-center justify-center gap-2 py-3 text-center apaisado:py-1">
          <p className="text-etiqueta text-tinta-suave">¿Cuánto paga hoy?</p>
          <p
            aria-live="polite"
            aria-label={`Abono: ${shown.whole}.${shown.fraction} pesos`}
            className="flex items-baseline text-cifra-xl apaisado:[--tope-cifra:3.5rem]"
            style={{ fontSize: `min(var(--tope-cifra, 5.25rem), ${amountSize}cqw)` }}
          >
            <span className="mr-1 text-[0.55em] tracking-normal text-paprika">$</span>
            {shown.whole}
            <span className="text-[0.5em] tracking-normal text-tinta-suave">.{shown.fraction}</span>
          </p>
          <p className="inline-flex min-h-8 flex-wrap items-center justify-center gap-1 rounded-total bg-amarillo-tenue px-3 text-etiqueta text-tinta">
            {cents !== null && cents <= available ? (
              <>
                Quedará debiendo{" "}
                <Money cents={customer.balanceCents - cents} className="text-etiqueta" />
              </>
            ) : (
              <>
                Se le puede cobrar hasta <Money cents={available} className="text-etiqueta" />
              </>
            )}
          </p>
        </div>

        <div className="pt-3 apaisado:col-start-2 apaisado:row-span-2 apaisado:row-start-1 apaisado:pt-0">
          <TecladoMontos onKey={press} />
        </div>

        <div className="grid gap-2 pt-4 apaisado:col-start-1 apaisado:pt-2">
          {explanation !== null && (
            <p
              role={problem === "EMPTY" ? undefined : "alert"}
              className={
                problem === "EMPTY"
                  ? "text-center text-nota text-tinta-suave"
                  : "rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
              }
            >
              {explanation}
            </p>
          )}
          <BotonPrincipal type="submit" disabled={problem !== null}>
            {cents !== null && problem === null
              ? `Cobrar ${formatCents(cents)}`
              : "Cobrar una parte"}
          </BotonPrincipal>
        </div>
      </form>
    </Sheet>
  );
}
