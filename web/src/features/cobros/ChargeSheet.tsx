"use client";

import { ChevronRight, Link2, QrCode, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import type { Channel, Charge, Customer } from "@/lib/types";

const CHANNELS = [
  {
    channel: "QR",
    icon: QrCode,
    title: "QR en mostrador",
    hint: () => "El cliente lo escanea con la app de su banco.",
  },
  {
    channel: "PUSH",
    icon: Smartphone,
    title: "Solicitud al celular",
    hint: (customer: Customer) => `Le llega a su banco, al ${customer.phoneMasked}.`,
  },
  {
    channel: "LINK",
    icon: Link2,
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
      <div className="grid gap-3">
        <p className="rounded-3xl bg-brand-soft px-5 py-4 text-brand-strong">
          <span className="block text-sm font-semibold">Total a cobrar</span>
          <Money split cents={amountCents} className="text-4xl font-semibold" />
          <span className="mt-0.5 block text-sm">
            {debtIds.length === 1 ? "1 nota" : `${debtIds.length} notas`}
          </span>
        </p>
        {CHANNELS.filter((option) => !(option.channel === "LINK" && linkUnavailable)).map(
          (option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.channel}
                type="button"
                disabled={busy !== null}
                aria-busy={busy === option.channel || undefined}
                onClick={() => void charge(option.channel)}
                className="flex min-h-18 items-center gap-4 rounded-3xl border border-line bg-surface p-4 text-left transition-transform duration-150 active:scale-[0.98] disabled:opacity-60"
              >
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-amber-soft text-amber-ink">
                  <Icon
                    className={busy === option.channel ? "size-6 animate-pulse" : "size-6"}
                    aria-hidden
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{option.title}</span>
                  <span className="block text-sm text-muted">{option.hint(customer)}</span>
                </span>
                <ChevronRight className="size-5 text-muted" aria-hidden />
              </button>
            );
          },
        )}
        <ErrorNote error={error} />
      </div>
    </Sheet>
  );
}
