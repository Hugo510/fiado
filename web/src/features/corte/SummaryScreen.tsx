"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BotonCuadrado, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Folio } from "@/components/ui/Folio";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { FindReceipt } from "@/features/comprobantes/FindReceipt";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { clockTime, isoDay, longDay, shiftIsoDay } from "@/lib/time";
import type { Channel, DaySummary, Origin } from "@/lib/types";
import { useResource } from "@/lib/useResource";

const CHANNEL_LABEL: Record<Channel, string> = {
  QR: "Código en mostrador",
  PUSH: "Solicitud al celular",
  LINK: "Link de pago",
};

const ORIGIN_COLLECTED: Record<Origin, string> = {
  COUNTER: "En el mostrador",
  CUSTOMER: "Desde su celular",
  PAYDAY: "Día de pago",
};
const ORIGINS: readonly Origin[] = ["COUNTER", "CUSTOMER", "PAYDAY"];

/** Corte del día e historial. Solo del dueño. */
export function SummaryScreen() {
  return (
    <AppShell ownerOnly>
      <Summary />
    </AppShell>
  );
}

function Summary() {
  const { api, me } = useSession();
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
      <h1 className="pb-3 text-titular">Corte</h1>

      <div className="flex items-center justify-between gap-3">
        <BotonCuadrado label="Ver el día anterior" onClick={() => setDay(shiftIsoDay(shown, -1))}>
          <ChevronLeft className="size-5" strokeWidth={3.2} aria-hidden />
        </BotonCuadrado>
        <p className="text-center text-subtitulo first-letter:uppercase" aria-live="polite">
          {data?.isToday ? "Hoy" : longDay(shown)}
        </p>
        <BotonCuadrado
          label="Ver el día siguiente"
          onClick={() => setDay(shiftIsoDay(shown, 1))}
          disabled={!data || data.isToday}
        >
          <ChevronRight className="size-5" strokeWidth={3.2} aria-hidden />
        </BotonCuadrado>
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
        <div key={data.date} className="grid animate-rise gap-3 pt-5">
          <section className="grid">
            <p className="text-etiqueta text-tinta-suave">
              {data.isToday ? "Cobrado hoy" : "Cobrado ese día"}
            </p>
            <Money size="grande" acento cents={data.collectedCents} />
            <p className="text-nota text-tinta-suave">
              {data.collectedCount === 1 ? "1 pago" : `${data.collectedCount} pagos`}
              {data.partialCount > 0 &&
                (data.partialCount === 1 ? ", 1 fue abono" : `, ${data.partialCount} fueron abonos`)}
            </p>
            {data.collectedCents > 0 && (
              <dl className="grid gap-1 pt-2">
                {ORIGINS.filter((origin) => data.collectedByOrigin[origin] > 0).map((origin) => (
                  <div key={origin} className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <dt className="text-tinta-suave">{ORIGIN_COLLECTED[origin]}</dt>
                    <dd>
                      <Money cents={data.collectedByOrigin[origin]} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {(data.simulatedCount ?? 0) > 0 && (
            // Lo simulado va aparte: bajó notas, pero no es dinero cobrado.
            <section
              aria-label="Pagos simulados"
              className="grid gap-1 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue p-3"
            >
              <p className="text-etiqueta font-black">Simulado en la demostración</p>
              <Money cents={data.simulatedCents ?? 0} className="text-titular" />
              <p className="text-nota">
                {data.simulatedCount === 1
                  ? "1 pago de demostración."
                  : `${data.simulatedCount} pagos de demostración.`}{" "}
                No se movió dinero y no cuenta en lo cobrado.
              </p>
            </section>
          )}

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
            <div className="grid justify-items-start gap-2 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue p-3">
              <p className="flex flex-wrap items-center gap-2">
                {data.openExceptions > 0 ? (
                  <span className="text-etiqueta font-black">Por revisar</span>
                ) : (
                  <PastillaEstado tono="corriente">Revisado</PastillaEstado>
                )}
                {data.exceptionCount > 0 && <Money cents={data.exceptionCents} />}
              </p>
              {data.exceptionCount > 0 && (
                <p className="text-nota">
                  {data.exceptionCount === 1
                    ? "Llegó 1 pago que no saldó ninguna nota."
                    : `Llegaron ${data.exceptionCount} pagos que no saldaron ninguna nota.`}{" "}
                  {me?.store.demo
                    ? "En la demostración los pagos simulados no mueven dinero."
                    : "El dinero ya está en tu cuenta."}
                </p>
              )}
              <Link href="/excepciones/" className={`${CLASE_ENLACE} text-tinta underline`}>
                {data.openExceptions === 0
                  ? "Ver casos resueltos"
                  : data.openExceptions === 1
                    ? "Revisar 1 caso"
                    : `Revisar ${data.openExceptions} casos`}
                <ChevronRight className="size-5" strokeWidth={TRAZO} aria-hidden />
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
              <ul className="divide-y-(length:--borde-ancho) divide-borde rounded-radio border-(length:--borde-ancho) border-borde">
                {data.payments.map((payment) => (
                  <li key={payment.transactionId} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                    <span className="grid min-w-32 flex-1">
                      <span className="text-nombre break-words">
                        {payment.customerName ?? "Pago sin nota"}
                      </span>
                      <span className="text-nota text-tinta-suave">
                        {clockTime(payment.paidAt)} · {CHANNEL_LABEL[payment.channel]}
                        {payment.late && " · fuera de tiempo"}
                        {payment.demo && " · de demostración"}
                      </span>
                      {payment.receiptId && payment.folio && (
                        <Link
                          href={`/comprobante/?id=${encodeURIComponent(payment.receiptId)}&de=corte`}
                          className={CLASE_ENLACE}
                        >
                          Comprobante <Folio>{payment.folio}</Folio>
                        </Link>
                      )}
                    </span>
                    <span className="grid justify-items-end gap-1">
                      <Money cents={payment.amountCents} />
                      {!payment.settled && <PastillaEstado tono="espera">No saldó nota</PastillaEstado>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <div className="pt-5">
        <FindReceipt />
      </div>
    </>
  );
}

function Tile({ label, cents, note }: { label: string; cents: number; note: string }) {
  return (
    <section className="grid min-w-32 flex-1 rounded-radio border-(length:--borde-ancho) border-borde p-3">
      <p className="text-etiqueta text-tinta-suave">{label}</p>
      <Money cents={cents} className="text-titular" />
      <p className="text-nota text-tinta-suave">{note}</p>
    </section>
  );
}
