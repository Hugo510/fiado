"use client";

import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Link2,
  NotebookPen,
  QrCode,
  ReceiptText,
  Smartphone,
  Wallet,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Pill } from "@/components/ui/Pill";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { clockTime, isoDay, longDay, shiftIsoDay } from "@/lib/time";
import type { Channel, DaySummary } from "@/lib/types";
import { useResource } from "@/lib/useResource";

const CHANNEL_ICON: Record<Channel, typeof QrCode> = { QR: QrCode, PUSH: Smartphone, LINK: Link2 };
const CHANNEL_LABEL: Record<Channel, string> = {
  QR: "QR en mostrador",
  PUSH: "Solicitud al celular",
  LINK: "Link de pago",
};

/** Corte del día e historial. Solo del dueño. */
export function SummaryScreen() {
  return (
    <AppShell ownerOnly>
      <Summary />
    </AppShell>
  );
}

function Summary() {
  const { api } = useSession();
  const { revision } = useMostrador();
  const [day, setDay] = useState<string | null>(null); // null: hoy, según el servidor
  const summary = useResource(
    `summary:${day ?? "today"}`,
    () => api<DaySummary>(`/api/summary${day ? `?date=${day}` : ""}`),
    revision,
  );
  const data = summary.data;
  const shown = data?.date ?? day ?? isoDay(new Date());

  return (
    <>
      <header className="pt-safe pb-3">
        <h1 className="pt-3 font-display text-[2rem] leading-tight font-semibold tracking-tight">
          Corte
        </h1>
      </header>

      <div className="flex items-center justify-between gap-2 rounded-full border border-line bg-surface p-1">
        <button
          type="button"
          onClick={() => setDay(shiftIsoDay(shown, -1))}
          aria-label="Día anterior"
          className="grid size-11 place-items-center rounded-full text-ink hover:bg-surface-2 active:scale-95"
        >
          <ChevronLeft className="size-5" aria-hidden />
        </button>
        <p className="text-center font-semibold first-letter:uppercase" aria-live="polite">
          {data?.isToday ? "Hoy" : longDay(shown)}
        </p>
        <button
          type="button"
          onClick={() => setDay(shiftIsoDay(shown, 1))}
          disabled={!data || data.isToday}
          aria-label="Día siguiente"
          className="grid size-11 place-items-center rounded-full text-ink hover:bg-surface-2 active:scale-95 disabled:opacity-30"
        >
          <ChevronRight className="size-5" aria-hidden />
        </button>
      </div>

      {summary.loading && (
        <div className="mt-4">
          <ListSkeleton rows={4} />
        </div>
      )}
      {!data && summary.error && (
        <LoadError error={summary.error} onRetry={() => void summary.reload()} />
      )}

      {data && (
        <div key={data.date} className="mt-4 grid animate-rise gap-3">
          <section className="relative overflow-hidden rounded-[28px] bg-brand p-5 text-on-brand shadow-card">
            <span
              aria-hidden
              className="absolute -top-10 -right-8 size-40 rounded-full bg-amber/25 blur-2xl"
            />
            <p className="text-sm font-semibold opacity-85">
              {data.isToday ? "Cobrado hoy" : "Cobrado ese día"}
            </p>
            <Money
              split
              cents={data.collectedCents}
              className="block text-[2.8rem] leading-none font-semibold"
            />
            <p className="mt-2 text-sm opacity-85">
              {data.collectedCount === 1 ? "1 pago" : `${data.collectedCount} pagos`}
            </p>
          </section>

          <div className="grid grid-cols-2 gap-3">
            <Tile
              icon={<NotebookPen className="size-5" aria-hidden />}
              label="Fiado anotado"
              cents={data.notedCents}
              note={data.notedCount === 1 ? "1 nota" : `${data.notedCount} notas`}
            />
            <Tile
              icon={<Wallet className="size-5" aria-hidden />}
              label="Por cobrar hoy"
              cents={data.outstandingCents}
              note={
                data.owingCustomers === 1 ? "1 cliente debe" : `${data.owingCustomers} clientes deben`
              }
            />
          </div>

          {data.exceptionCount > 0 && (
            <p className="flex items-start gap-3 rounded-3xl border border-amber/50 bg-amber-soft p-4 text-amber-ink">
              <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
              <span className="text-sm">
                <span className="block font-semibold">
                  <Money cents={data.exceptionCents} /> por revisar
                </span>
                {data.exceptionCount === 1
                  ? "Llegó 1 pago que no saldó ninguna nota."
                  : `Llegaron ${data.exceptionCount} pagos que no saldaron ninguna nota.`}{" "}
                El dinero ya está en tu cuenta.
              </span>
            </p>
          )}

          <section aria-labelledby="pagos" className="mt-2">
            <h2 id="pagos" className="mb-2 text-sm font-bold tracking-wide text-muted uppercase">
              Pagos recibidos
            </h2>
            {data.payments.length === 0 ? (
              <EmptyState
                icon={<ReceiptText className="size-7" aria-hidden />}
                title="Sin pagos este día"
              >
                Cuando un cliente pague, aparecerá aquí con su hora.
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line rounded-3xl border border-line bg-surface">
                {data.payments.map((payment) => {
                  const Icon = CHANNEL_ICON[payment.channel] ?? QrCode;
                  return (
                    <li key={payment.transactionId} className="flex items-center gap-3 px-4 py-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-surface-2 text-muted">
                        <Icon className="size-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">
                          {payment.customerName ?? "Pago sin nota"}
                        </span>
                        <span className="block text-sm text-muted">
                          {clockTime(payment.paidAt)} · {CHANNEL_LABEL[payment.channel]}
                        </span>
                      </span>
                      <span className="grid justify-items-end gap-1">
                        <Money cents={payment.amountCents} className="font-semibold" />
                        {!payment.settled && <Pill tone="amber">Por revisar</Pill>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Tile({
  icon,
  label,
  cents,
  note,
}: {
  icon: ReactNode;
  label: string;
  cents: number;
  note: string;
}) {
  return (
    <section className="rounded-3xl border border-line bg-surface p-4 shadow-card">
      <p className="flex items-center gap-2 text-sm font-semibold text-muted">
        <span className="text-brand">{icon}</span>
        {label}
      </p>
      <Money cents={cents} className="mt-1 block text-2xl font-semibold" />
      <p className="text-sm text-muted">{note}</p>
    </section>
  );
}
