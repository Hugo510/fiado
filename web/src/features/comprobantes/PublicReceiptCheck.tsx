"use client";

import { useEffect } from "react";
import { PublicPage } from "@/components/PublicPage";
import { ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { TarjetaComprobante } from "@/components/ui/TarjetaComprobante";
import { ApiError, apiFetch } from "@/lib/api";
import { completeTourStep, markDemoStore } from "@/lib/demo";
import type { ReceiptCard } from "@/lib/types";
import { useResource } from "@/lib/useResource";

/**
 * Comprobación pública de un comprobante: la abre cualquiera con su enlace o
 * su código, sin sesión. Consulta en vivo y dice si el pago existe.
 */
export function PublicReceiptCheck({ token }: { token: string }) {
  const found = useResource(`comprobar:${token}`, () =>
    apiFetch<{ receipt: ReceiptCard }>("/public/receipt", { token }),
  );
  const missing = found.error instanceof ApiError && found.error.code === "RECEIPT_NOT_FOUND";
  const demo = found.data?.receipt.demo === true;
  useEffect(() => {
    if (!demo) return;
    markDemoStore(true);
    completeTourStep("comprobar");
  }, [demo]);

  return (
    <PublicPage>
      <div className="grid animate-rise gap-4 pb-5">
        <h1 className="pt-3 text-titular">Comprobar comprobante</h1>
        {found.loading ? (
          <div aria-busy="true" aria-label="Consultando el comprobante">
            <ListSkeleton rows={3} />
          </div>
        ) : found.data ? (
          <>
            {found.data.receipt.demo ? (
              <p className="text-subtitulo">
                De demostración. El comprobante existe, pero no se movió dinero.
              </p>
            ) : (
              <p className="text-subtitulo text-verde">Válido. Este pago sí se recibió.</p>
            )}
            <TarjetaComprobante voz="publico" receipt={found.data.receipt} />
          </>
        ) : missing ? (
          <div className="grid gap-1 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue p-3">
            <p className="text-subtitulo">No encontramos este comprobante</p>
            <p>Puede ser falso. Ningún pago de este negocio corresponde a este enlace.</p>
          </div>
        ) : (
          <LoadError error={found.error} onRetry={() => void found.reload()} />
        )}
        <p className="text-nota text-tinta-suave">
          Una captura de pantalla no es un comprobante. La única prueba es esta consulta en vivo.
        </p>
      </div>
    </PublicPage>
  );
}
