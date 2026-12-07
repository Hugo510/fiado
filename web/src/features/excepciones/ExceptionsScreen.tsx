"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Status } from "@/components/ui/Status";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { relativeDay } from "@/lib/time";
import type { ExceptionCase, ExceptionTray } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { ResolveSheet } from "./ResolveSheet";
import { reasonText } from "./reasons";

/** Bandeja de excepciones: lo que llegó de pey y no saldó ninguna nota. Solo del dueño. */
export function ExceptionsScreen() {
  return (
    <AppShell back="/corte/" title="Por revisar" ownerOnly>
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
  const data = tray.data;

  return (
    <>
      <p className="pb-4 text-nota text-tinta-suave">
        Aquí queda lo que llegó de pey y no saldó ninguna nota. El dinero ya está en tu cuenta:
        decide qué hacer y deja una nota para cerrarlo.
      </p>

      {tray.loading && <ListSkeleton rows={3} />}
      {!data && tray.error && <LoadError error={tray.error} onRetry={() => void tray.reload()} />}

      {data && (
        <div className="grid animate-rise gap-6">
          {data.open.length === 0 ? (
            <EmptyState title="Nada por revisar">
              Cuando llegue un pago que no cuadre con ningún cobro, aparecerá aquí.
            </EmptyState>
          ) : (
            <ul className="grid gap-2" aria-label="Casos por revisar">
              {data.open.map((item) => (
                <li
                  key={item.id}
                  className="grid gap-2 rounded-radio border border-renglon-fuerte bg-superficie p-4"
                >
                  <CaseSummary item={item} />
                  <Button
                    variant="secondary"
                    onClick={() => setResolving(item)}
                    aria-label={`Resolver: ${reasonText(item.reason).title}, ${relativeDay(item.createdAt)}`}
                  >
                    Resolver
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {data.resolved.length > 0 && (
            <section aria-labelledby="resueltos">
              <h2 id="resueltos" className="pb-2 text-etiqueta text-tinta-suave">
                Resueltos
              </h2>
              <ul className="divide-y divide-renglon rounded-radio border border-renglon bg-superficie">
                {data.resolved.map((item) => (
                  <li key={item.id} className="grid gap-2 p-4">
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
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <span className="min-w-32 flex-1">
          <span className="block break-words font-bold">{text.title}</span>
          <span className="block text-nota text-tinta-suave">
            <span className="first-letter:uppercase">{relativeDay(item.createdAt)}</span>
            {item.customerName ? ` · Cobro de ${item.customerName}` : ""}
          </span>
        </span>
        <span className="grid justify-items-end">
          {item.amountCents !== null && <Money cents={item.amountCents} />}
          {item.status === "OPEN" ? (
            <Status tone="pendiente">Por revisar</Status>
          ) : (
            <Status tone="pagado">Resuelto</Status>
          )}
        </span>
      </div>
      <p className="text-nota">{text.explanation}</p>
    </div>
  );
}
