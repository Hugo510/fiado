"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { disputeReasonLabel } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import type { DisputeList } from "@/lib/types";
import { useResource } from "@/lib/useResource";

/**
 * «Notas en duda» en la Libreta: las notas que algún cliente dijo no reconocer
 * y la tienda aún no revisa. Si no hay ninguna, la sección no aparece ni se
 * consulta: la Libreta ya sabe cuántas hay por lo que trae de cada cliente.
 */
export function DisputesSection({ expected }: { expected: number }) {
  if (expected === 0) return null;
  return <Disputes expected={expected} />;
}

function Disputes({ expected }: { expected: number }) {
  const { api, isOwner } = useSession();
  const { revision } = useMostrador();
  const list = useResource(
    "disputes",
    () => api<DisputeList>("/api/disputes"),
    revision * 1000 + expected,
  );

  const heading = (
    <h2 id="notas-en-duda" className="text-etiqueta text-tinta">
      Notas en duda
    </h2>
  );
  if (list.loading && !list.data) return null;
  if (!list.data) {
    return (
      <section aria-labelledby="notas-en-duda" className="grid gap-2">
        {heading}
        <ErrorNote error={list.error} />
        <button
          type="button"
          className={`${CLASE_ENLACE} justify-self-start`}
          onClick={() => void list.reload()}
        >
          Volver a intentar
        </button>
      </section>
    );
  }
  const { count, totalCents, disputes } = list.data;
  if (count === 0) return null;

  return (
    <section aria-labelledby="notas-en-duda" className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {heading}
        <p className="text-nota text-tinta-suave">
          {count === 1 ? "1 nota" : `${count} notas`}
          {/* La suma de varios clientes es solo del dueño. */}
          {isOwner && ` · ${formatCents(totalCents)}`}
        </p>
      </div>
      <p className="text-nota text-tinta-suave">
        No entran en ningún cobro hasta que las revises.
      </p>
      <ul className="grid gap-2">
        {disputes.map(({ customer, debt }) => (
          <li key={debt.id}>
            <Link
              href={`/cliente/?id=${encodeURIComponent(customer.id)}`}
              className={`${CLASE_FILA} flex-wrap pl-3`}
            >
              <span className="grid min-w-32 flex-1 justify-items-start gap-1">
                <span className="text-nombre break-words">{customer.name}</span>
                <span className="text-nota break-words text-tinta-suave">{debt.concept}</span>
                <PastillaEstado tono="espera">
                  {disputeReasonLabel(debt.dispute?.reason ?? null, "store")}
                </PastillaEstado>
              </span>
              <Money cents={debt.dispute?.cents ?? debt.remainingCents} />
              <ChevronRight className="size-5 shrink-0 text-tinta" strokeWidth={TRAZO} aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
