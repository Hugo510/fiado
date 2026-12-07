"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Status } from "@/components/ui/Status";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { clockTime, isoDay, longDay, shiftIsoDay } from "@/lib/time";
import type { Channel, DaySummary } from "@/lib/types";
import { useResource } from "@/lib/useResource";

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
      <h1 className="pb-4 text-titular">Corte</h1>

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setDay(shiftIsoDay(shown, -1))}
          className="inline-flex min-h-toque items-center gap-2 text-etiqueta text-paprika"
        >
          <ChevronLeft className="size-5" aria-hidden />
          Antes
        </button>
        <p className="text-center font-bold first-letter:uppercase" aria-live="polite">
          {data?.isToday ? "Hoy" : longDay(shown)}
        </p>
        <button
          type="button"
          onClick={() => setDay(shiftIsoDay(shown, 1))}
          disabled={!data || data.isToday}
          className="inline-flex min-h-toque items-center gap-2 text-etiqueta text-paprika disabled:text-tinta-suave disabled:opacity-50"
        >
          Después
          <ChevronRight className="size-5" aria-hidden />
        </button>
      </div>

      {summary.loading && (
        <div className="pt-4">
          <ListSkeleton rows={4} />
        </div>
      )}
      {!data && summary.error && (
        <LoadError error={summary.error} onRetry={() => void summary.reload()} />
      )}

      {data && (
        <div key={data.date} className="grid animate-rise gap-4 pt-4">
          <section className="grid">
            <p className="text-etiqueta text-tinta-suave">
              {data.isToday ? "Cobrado hoy" : "Cobrado ese día"}
            </p>
            <Money size="xl" cents={data.collectedCents} />
            <p className="text-nota text-tinta-suave">
              {data.collectedCount === 1 ? "1 pago" : `${data.collectedCount} pagos`}
            </p>
          </section>

          <div className="flex flex-wrap gap-2">
            <Tile
              label="Fiado anotado"
              cents={data.notedCents}
              note={data.notedCount === 1 ? "1 nota" : `${data.notedCount} notas`}
            />
            <Tile
              label="Por cobrar hoy"
              cents={data.outstandingCents}
              note={
                data.owingCustomers === 1 ? "1 cliente debe" : `${data.owingCustomers} clientes deben`
              }
            />
          </div>

          {(data.exceptionCount > 0 || data.openExceptions > 0) && (
            <div className="grid gap-2 rounded-radio border border-renglon-fuerte bg-superficie p-4">
              <p className="flex flex-wrap items-baseline gap-2">
                {data.openExceptions > 0 ? (
                  <Status tone="pendiente">Por revisar</Status>
                ) : (
                  <Status tone="pagado">Revisado</Status>
                )}
                {data.exceptionCount > 0 && <Money cents={data.exceptionCents} />}
              </p>
              {data.exceptionCount > 0 && (
                <p className="text-nota">
                  {data.exceptionCount === 1
                    ? "Llegó 1 pago que no saldó ninguna nota."
                    : `Llegaron ${data.exceptionCount} pagos que no saldaron ninguna nota.`}{" "}
                  El dinero ya está en tu cuenta.
                </p>
              )}
              <Link
                href="/excepciones/"
                className="inline-flex min-h-toque items-center gap-2 text-etiqueta text-paprika"
              >
                {data.openExceptions === 0
                  ? "Ver casos resueltos"
                  : data.openExceptions === 1
                    ? "Revisar 1 caso"
                    : `Revisar ${data.openExceptions} casos`}
                <ChevronRight className="size-5" aria-hidden />
              </Link>
            </div>
          )}

          <section aria-labelledby="pagos" className="pt-2">
            <h2 id="pagos" className="pb-2 text-etiqueta text-tinta-suave">
              Pagos recibidos
            </h2>
            {data.payments.length === 0 ? (
              <EmptyState title="Sin pagos este día">
                Cuando un cliente pague, aparecerá aquí con su hora.
              </EmptyState>
            ) : (
              <ul className="divide-y divide-renglon rounded-radio border border-renglon bg-superficie">
                {data.payments.map((payment) => (
                  <li key={payment.transactionId} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
                    <span className="min-w-32 flex-1">
                      <span className="block break-words font-bold">
                        {payment.customerName ?? "Pago sin nota"}
                      </span>
                      <span className="block text-nota text-tinta-suave">
                        {clockTime(payment.paidAt)} · {CHANNEL_LABEL[payment.channel]}
                      </span>
                    </span>
                    <span className="grid justify-items-end">
                      <Money cents={payment.amountCents} />
                      {!payment.settled && <Status tone="neutral">No saldó nota</Status>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Tile({ label, cents, note }: { label: string; cents: number; note: string }) {
  return (
    <section className="grid min-w-32 flex-1 rounded-radio border border-renglon bg-superficie p-4">
      <p className="text-etiqueta text-tinta-suave">{label}</p>
      <Money cents={cents} />
      <p className="text-nota text-tinta-suave">{note}</p>
    </section>
  );
}
