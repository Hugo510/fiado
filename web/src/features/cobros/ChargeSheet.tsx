"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import type { Channel, Charge, Customer } from "@/lib/types";

const CHANNELS = [
  {
    channel: "QR",
    title: "QR en mostrador",
    hint: () => "El cliente lo escanea con la app de su banco.",
  },
  {
    channel: "PUSH",
    title: "Solicitud al celular",
    hint: (customer: Customer) => `Le llega a su banco, al ${customer.phoneMasked}.`,
  },
  {
    channel: "LINK",
    title: "Link de pago",
    hint: () => "Para compartir por mensaje. Vale 24 horas.",
  },
] as const;

function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  readonly debtIds: readonly string[];
  readonly amountCents: number;
  readonly onClose: () => void;
  readonly onCreated: (charge: Charge) => void;
}

/** Elegir cómo cobrar. Un doble toque no crea dos cobros: viaja la misma clave. */
export function ChargeSheet({ open, customer, debtIds, amountCents, onClose, onCreated }: Props) {
  const { api } = useSession();
  const [busy, setBusy] = useState<Channel | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [linkUnavailable, setLinkUnavailable] = useState(false);
  // La clave identifica este intento de cobro: se renueva al abrir la hoja.
  const key = useRef(newIdempotencyKey());
  useEffect(() => {
    if (open) key.current = newIdempotencyKey();
  }, [open, debtIds]);

  const charge = async (channel: Channel) => {
    if (busy) return;
    setBusy(channel);
    setError(null);
    try {
      const { charge: created } = await api<{ charge: Charge }>("/api/charges", {
        method: "POST",
        body: { debtIds, channel },
        idempotencyKey: `${key.current}${channel}`.slice(0, 64),
      });
      onCreated(created);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "CHANNEL_UNAVAILABLE") {
        setLinkUnavailable(true);
      }
      setError(failure);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="¿Cómo cobras?" description={`A ${customer.name}`}>
      <div className="grid gap-4">
        <p className="grid">
          <span className="text-etiqueta text-tinta-suave">Total a cobrar</span>
          <Money size="xl" cents={amountCents} />
          <span className="text-nota text-tinta-suave">
            {debtIds.length === 1 ? "1 nota" : `${debtIds.length} notas`}
          </span>
        </p>
        {CHANNELS.filter((option) => !(option.channel === "LINK" && linkUnavailable)).map(
          (option) => (
            <button
              key={option.channel}
              type="button"
              disabled={busy !== null}
              aria-busy={busy === option.channel || undefined}
              onClick={() => void charge(option.channel)}
              className={cx(
                "flex min-h-toque items-center gap-4 rounded-radio p-4 text-left disabled:opacity-50",
                option.channel === "QR"
                  ? "bg-paprika text-sobre-paprika"
                  : "border border-renglon-fuerte bg-superficie text-tinta",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-etiqueta">{option.title}</span>
                <span className="block text-nota">{option.hint(customer)}</span>
              </span>
              <ChevronRight className="size-5 shrink-0" aria-hidden />
            </button>
          ),
        )}
        <ErrorNote error={error} />
      </div>
    </Sheet>
  );
}
