"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { CLASE_ENLACE, CLASE_PRINCIPAL } from "@/components/ui/botones";
import { CompartirEnlace } from "@/components/ui/CompartirEnlace";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { TarjetaComprobante } from "@/components/ui/TarjetaComprobante";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import { receiptUrl } from "@/lib/links";
import { formatCents } from "@/lib/money";
import type { Receipt } from "@/lib/types";
import { useResource } from "@/lib/useResource";

/** Un comprobante, consultado en vivo. Llega con ?id= desde la cuenta, el cobro o el corte. */
export function ReceiptScreen() {
  const params = useSearchParams();
  const id = params.get("id");
  const from = params.get("de");
  // Solo se vuelve a pantallas propias: la cuenta del cliente o el corte.
  const back = from === "corte" ? "/corte/" : null;
  return (
    <AppShell back={back ?? "/"} backLabel="Volver" title="Comprobante">
      {id ? <ReceiptView id={id} back={back} /> : <Missing />}
    </AppShell>
  );
}

function ReceiptView({ id, back }: { id: string; back: string | null }) {
  const { api, me } = useSession();
  const found = useResource(`receipt:${id}`, () =>
    api<{ receipt: Receipt }>(`/api/receipts/${encodeURIComponent(id)}`),
  );

  if (found.loading) return <ListSkeleton rows={3} />;
  if (!found.data) {
    if (found.error instanceof ApiError && found.error.status === 404) return <Missing />;
    return <LoadError error={found.error} onRetry={() => void found.reload()} />;
  }
  const { receipt } = found.data;
  const account = `/cliente/?id=${encodeURIComponent(receipt.customerId)}`;
  return (
    <div className="grid animate-rise gap-4">
      <TarjetaComprobante receipt={receipt} />
      <p className="text-nota text-tinta-suave">
        Una captura de pantalla no es un comprobante. La única prueba es esta consulta en vivo:
        búscalo por su folio en el Corte.
      </p>
      {receipt.shareToken && (
        <section aria-labelledby="compartir-comprobante" className="grid gap-3">
          <h2 id="compartir-comprobante" className="text-etiqueta text-tinta-suave">
            Para que {receipt.customerFirstName} lo guarde o lo enseñe
          </h2>
          <CompartirEnlace
            url={receiptUrl(window.location.origin, receipt.shareToken)}
            qrLabel={`Código para comprobar el comprobante ${receipt.folio}`}
            message={`Comprobante ${receipt.folio} de ${receipt.storeName} por ${formatCents(receipt.amountCents)}. Compruébalo aquí:`}
            action="Compartir comprobante"
          />
          {me?.store.demo && (
            // En la demostración, la comprobación pública queda a un toque.
            <a
              href={receiptUrl(window.location.origin, receipt.shareToken)}
              target="_blank"
              rel="noreferrer"
              className={`${CLASE_ENLACE} justify-self-start`}
            >
              Comprobar este folio en otra pestaña
            </a>
          )}
        </section>
      )}
      <Link href={back ?? account} className={CLASE_PRINCIPAL}>
        {back ? "Volver al corte" : `Ver la cuenta de ${receipt.customerFirstName}`}
      </Link>
    </div>
  );
}

function Missing() {
  return (
    <EmptyState title="No encontramos este comprobante">
      Puede ser falso. Un comprobante de Fiado siempre se puede consultar aquí con su folio.
    </EmptyState>
  );
}
