"use client";

import { ShieldCheck, UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import type { Customer } from "@/lib/types";

interface Props {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (customer: Customer) => void;
}

/** Alta de cliente: nombre, celular y su consentimiento explícito. */
export function NewCustomerSheet({ open, onClose, onCreated }: Props) {
  const { api } = useSession();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const digits = phone.replace(/\D/g, "");
  const ready = name.trim().length > 0 && digits.length === 10 && consent;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { customer } = await api<{ customer: Customer }>("/api/customers", {
        method: "POST",
        body: { name, phone: digits, consent: true },
      });
      setName("");
      setPhone("");
      setConsent(false);
      onCreated(customer);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Nuevo cliente"
      description="Solo guardamos su nombre y su celular."
    >
      <form onSubmit={submit} className="grid gap-4">
        <Field
          label="Nombre"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          autoCapitalize="words"
          maxLength={60}
          placeholder="Como le dicen en la tienda"
          enterKeyHint="next"
        />
        <Field
          label="Celular"
          value={phone}
          onChange={(event) => setPhone(event.target.value.replace(/[^\d\s-]/g, "").slice(0, 14))}
          inputMode="numeric"
          autoComplete="off"
          placeholder="10 dígitos"
          hint="A este número llegan las solicitudes de cobro."
          error={digits.length > 10 ? "El celular debe tener 10 dígitos." : null}
          enterKeyHint="done"
        />
        <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-surface-2 p-4">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            className="mt-0.5 size-6 shrink-0 accent-(--brand)"
          />
          <span className="text-sm">
            <span className="flex items-center gap-1.5 font-semibold">
              <ShieldCheck className="size-4 text-brand" aria-hidden />
              El cliente está de acuerdo
            </span>
            <span className="mt-0.5 block text-muted">
              Aceptó que guardemos su nombre y celular para llevar su cuenta y cobrarle. Puede leer
              el{" "}
              <Link href="/privacidad/" className="font-semibold text-brand underline">
                aviso de privacidad
              </Link>
              .
            </span>
          </span>
        </label>
        <ErrorNote error={error} />
        <Button
          type="submit"
          size="lg"
          block
          busy={busy}
          disabled={!ready}
          icon={<UserRoundPlus className="size-5" aria-hidden />}
        >
          Guardar cliente
        </Button>
      </form>
    </Sheet>
  );
}
