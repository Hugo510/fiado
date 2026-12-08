"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { BotonSecundario, TRAZO } from "@/components/ui/botones";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Folio } from "@/components/ui/Folio";
import { Money } from "@/components/ui/Money";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { ORIGIN_LABEL, receiptTitle } from "@/lib/receipts";
import { dayOfMonth } from "@/lib/time";
import type { Receipt, ReceiptPage } from "@/lib/types";
import { useResource } from "@/lib/useResource";

interface MorePages {
  /** La primera página de la que cuelgan: si cambia, lo demás ya no vale. */
  readonly after: ReceiptPage;
  readonly receipts: readonly Receipt[];
  readonly nextCursor: string | null;
}

/** Comprobantes de un cliente, del más reciente al más viejo, de veinte en veinte. */
export function CustomerReceipts({ customerId }: { customerId: string }) {
  const { api } = useSession();
  const { revision } = useMostrador();
  const path = `/api/customers/${encodeURIComponent(customerId)}/receipts`;
  const first = useResource(`receipts:${customerId}`, () => api<ReceiptPage>(path), revision);
  const [more, setMore] = useState<MorePages | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<Error | null>(null);

  const page = first.data;
  const extra = page && more?.after === page ? more : null;
  const receipts = page ? [...page.receipts, ...(extra?.receipts ?? [])] : [];
  const nextCursor = extra ? extra.nextCursor : (page?.nextCursor ?? null);

  async function loadMore() {
    if (!page || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const next = await api<ReceiptPage>(`${path}?cursor=${encodeURIComponent(nextCursor)}`);
      setMore({
        after: page,
        receipts: [...(extra?.receipts ?? []), ...next.receipts],
        nextCursor: next.nextCursor,
      });
    } catch (error) {
      setMoreError(error as Error);
    } finally {
      setLoadingMore(false);
    }
  }

  if (page && receipts.length === 0) return null;

  return (
    <section className="pt-5" aria-labelledby="comprobantes">
      <h3 id="comprobantes" className="pb-2 text-etiqueta text-tinta-suave">
        Comprobantes
      </h3>
      {first.loading ? (
        <ListSkeleton rows={2} />
      ) : !page ? (
        <LoadError error={first.error} onRetry={() => void first.reload()} />
      ) : (
        <>
          <ul className="grid gap-2">
            {receipts.map((receipt) => (
              <li key={receipt.id}>
                <Link
                  href={`/comprobante/?id=${encodeURIComponent(receipt.id)}`}
                  className={CLASE_FILA}
                >
                  <span className="grid min-w-0 flex-1">
                    <span className="break-words font-extrabold">
                      {receiptTitle(receipt)} · <Folio>{receipt.folio}</Folio>
                    </span>
                    <span className="text-nota text-tinta-suave">
                      {dayOfMonth(receipt.issuedAt)} · {ORIGIN_LABEL[receipt.origin]}
                      {receipt.late ? " · fuera de tiempo" : ""}
                    </span>
                  </span>
                  <Money cents={receipt.amountCents} />
                  <ChevronRight aria-hidden strokeWidth={TRAZO} className="size-5 shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
          {moreError && (
            <div className="pt-2">
              <ErrorNote error={moreError} />
            </div>
          )}
          {nextCursor && (
            <div className="pt-3">
              <BotonSecundario disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? "Cargando…" : "Ver más"}
              </BotonSecundario>
            </div>
          )}
        </>
      )}
    </section>
  );
}
