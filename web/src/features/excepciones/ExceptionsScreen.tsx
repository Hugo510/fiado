"use client";

import Link from "next/link";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BotonSecundario, CLASE_ENLACE } from "@/components/ui/botones";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents } from "@/lib/money";
import { relativeDay } from "@/lib/time";
import type { ExceptionCase, ExceptionTray } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { ResolveSheet } from "./ResolveSheet";
import { reasonText } from "./reasons";

/** Bandeja de excepciones: lo que llegó de pey y no saldó ninguna nota. Solo del dueño. */
export function ExceptionsScreen() {
  return (
    <AppShell back="/corte/" backLabel="Volver al corte" title="Por revisar" ownerOnly>
      <Tray />
    </AppShell>
  );
}

function Tray() {
  const { api } = useSession();
  const { revision } = useMostrador();
  const toast = useToast();
  const tray = useResource("exceptions", () => api<ExceptionTray>("/api/exceptions"), revision);
  const [resolving, setResolving] = useState<ExceptionCase | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<{ id: string; error: unknown } | null>(null);
  const data = tray.data;

  /** Vuelve a aplicar un pago que se guardó sin tocar notas. Si se aplica, el caso se cierra solo. */
  const retry = async (item: ExceptionCase) => {
    if (retrying) return;
    setRetrying(item.id);
    setRetryError(null);
    try {
      await api(`/api/exceptions/${encodeURIComponent(item.id)}/retry`, { method: "POST" });
      toast("Pago aplicado a su cuenta");
      void tray.reload();
    } catch (failure) {
      setRetryError({ id: item.id, error: failure });
    } finally {
      setRetrying(null);
    }
  };

  return (
    <>
      <p className="pb-3 text-nota text-tinta-suave">
        Aquí queda lo que llegó de pey y no saldó ninguna nota. El dinero ya está en tu cuenta:
        decide qué hacer y deja una nota para cerrarlo.
      </p>

      {tray.loading && <ListSkeleton rows={3} />}
      {!data && tray.error && <LoadError error={tray.error} onRetry={() => void tray.reload()} />}

      {data && (
        <div className="grid animate-rise gap-5">
          {data.open.length === 0 ? (
            <EmptyState title="Nada por revisar">
              Cuando llegue un pago que no cuadre con ningún cobro, aparecerá aquí.
            </EmptyState>
          ) : (
            <ul className="grid gap-2" aria-label="Casos por revisar">
              {data.open.map((item) => (
                <li
                  key={item.id}
                  className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3"
                >
                  <CaseSummary item={item} />
                  {item.customerId && item.customerName && (
                    <Link
                      href={`/cliente/?id=${encodeURIComponent(item.customerId)}`}
                      className={`${CLASE_ENLACE} justify-self-start`}
                    >
                      Ver la cuenta de {item.customerName.split(" ")[0]}
                    </Link>
                  )}
                  {item.reason === "SETTLEMENT_CONFLICT" && (
                    <>
                      <BotonSecundario
                        onClick={() => void retry(item)}
                        busy={retrying === item.id}
                        aria-label={`Reintentar aplicar el pago, ${relativeDay(item.createdAt)}`}
                      >
                        Reintentar aplicar
                      </BotonSecundario>
                      {retryError?.id === item.id && <ErrorNote error={retryError.error} />}
                    </>
                  )}
                  <BotonSecundario
                    onClick={() => setResolving(item)}
                    aria-label={`Resolver este caso: ${reasonText(item.reason).title}, ${relativeDay(item.createdAt)}`}
                  >
                    Resolver este caso
                  </BotonSecundario>
                </li>
              ))}
            </ul>
          )}

          {data.resolved.length > 0 && (
            <section aria-labelledby="resueltos">
              <h2 id="resueltos" className="pb-2 text-etiqueta text-tinta-suave">
                Resueltos
              </h2>
              <ul className="divide-y-(length:--borde-ancho) divide-borde rounded-radio border-(length:--borde-ancho) border-borde">
                {data.resolved.map((item) => (
                  <li key={item.id} className="grid gap-2 p-3">
                    <CaseSummary item={item} />
                    <p className="break-words text-nota">
                      <span className="text-tinta-suave">
                        Nota{item.resolvedAt ? ` (${relativeDay(item.resolvedAt)})` : ""}:{" "}
                      </span>
                      {item.resolutionNote}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      <ResolveSheet
        item={resolving}
        onClose={() => setResolving(null)}
        onResolved={() => {
          setResolving(null);
          toast("Caso resuelto");
          void tray.reload();
        }}
      />
    </>
  );
}

export function CaseSummary({ item }: { item: ExceptionCase }) {
  const text = reasonText(item.reason);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-32 flex-1">
          <span className="block text-nombre break-words">{text.title}</span>
          <span className="block text-nota text-tinta-suave">
            <span className="first-letter:uppercase">{relativeDay(item.createdAt)}</span>
            {item.customerName ? ` · Cobro de ${item.customerName}` : ""}
          </span>
        </span>
        <span className="grid justify-items-end gap-1">
          {item.amountCents !== null && <Money cents={item.amountCents} />}
          {item.status === "OPEN" ? (
            <PastillaEstado tono="espera">Por revisar</PastillaEstado>
          ) : (
            <PastillaEstado tono="corriente">Resuelto</PastillaEstado>
          )}
        </span>
      </div>
      {/* Los dos montos juntos: qué llegó y de cuánto era el cobro. */}
      {item.amountCents !== null &&
        typeof item.expectedCents === "number" &&
        item.expectedCents !== item.amountCents && (
          <p className="text-etiqueta">
            Pagó {formatCents(item.amountCents)}; el cobro era de {formatCents(item.expectedCents)}.
          </p>
        )}
      <p className="text-nota">{text.explanation}</p>
    </div>
  );
}
