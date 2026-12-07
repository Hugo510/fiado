"use client";

import { Check, ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Avatar } from "@/components/ui/Avatar";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { Debe, PastillaEstado } from "@/components/ui/PastillaEstado";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toasts";
import { ChargeSheet } from "@/features/cobros/ChargeSheet";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { formatCents } from "@/lib/money";
import { relativeDay } from "@/lib/time";
import type { Customer, Debt } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { NewDebtSheet } from "./NewDebtSheet";

interface CustomerDebts {
  readonly customer: Customer;
  readonly debts: Debt[];
}

/** Cuenta de un cliente: lo que debe, anotar un fiado y cobrar. */
export function CustomerScreen() {
  const id = useSearchParams().get("id");
  return (
    <AppShell back="/" backLabel="Volver a la libreta" title="Cuenta">
      {id ? <CustomerAccount id={id} /> : <LoadError error={new Error("Falta el cliente.")} onRetry={() => history.back()} />}
    </AppShell>
  );
}

function CustomerAccount({ id }: { id: string }) {
  const { api, isOwner } = useSession();
  const { revision } = useMostrador();
  const router = useRouter();
  const toast = useToast();
  const account = useResource(
    `customer:${id}`,
    () => api<CustomerDebts>(`/api/customers/${encodeURIComponent(id)}/debts`),
    revision,
  );
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [noting, setNoting] = useState(false);
  const [charging, setCharging] = useState(false);
  const [cancelling, setCancelling] = useState<Debt | null>(null);

  const debts = account.data?.debts;
  const open = useMemo(() => (debts ?? []).filter((debt) => debt.status === "OPEN"), [debts]);
  const inCharge = useMemo(() => (debts ?? []).filter((debt) => debt.status === "CHARGING"), [debts]);
  const closed = useMemo(
    () => (debts ?? []).filter((debt) => debt.status === "PAID" || debt.status === "CANCELLED"),
    [debts],
  );
  const selected = open.filter((debt) => !excluded.has(debt.id));
  const selectedCents = selected.reduce((sum, debt) => sum + debt.amountCents, 0);

  if (account.loading) return <ListSkeleton rows={4} />;
  if (!account.data) {
    return <LoadError error={account.error} onRetry={() => void account.reload()} />;
  }
  const { customer } = account.data;

  const toggle = (debtId: string) =>
    setExcluded((current) => {
      const next = new Set(current);
      if (!next.delete(debtId)) next.add(debtId);
      return next;
    });

  return (
    <>
      <section className="flex animate-rise flex-wrap items-center gap-3 pb-3">
        <Avatar name={customer.name} />
        <div className="grid min-w-32 flex-1">
          <h2 className="text-subtitulo break-words">{customer.name}</h2>
          <p className="text-nota text-tinta-suave">{customer.phone ?? customer.phoneMasked}</p>
        </div>
        {customer.owes ? (
          <p className="grid justify-items-end">
            {isOwner && customer.balanceCents !== undefined && (
              <Money acento cents={customer.balanceCents} className="text-titular" />
            )}
            <Debe />
          </p>
        ) : (
          <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
        )}
      </section>

      {open.length > 0 ? (
        <BotonSecundario
          onClick={() => setNoting(true)}
          icon={<Plus className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          Anotar fiado
        </BotonSecundario>
      ) : (
        <BotonPrincipal
          onClick={() => setNoting(true)}
          icon={<Plus className="size-5 shrink-0" strokeWidth={3.6} aria-hidden />}
        >
          Anotar fiado a {customer.name.split(" ")[0]}
        </BotonPrincipal>
      )}

      {inCharge.length > 0 && (
        <section className="animate-rise pt-5" aria-labelledby="en-cobro">
          <h3 id="en-cobro" className="pb-2 text-etiqueta text-tinta-suave">
            En cobro
          </h3>
          <ul className="grid gap-2">
            {inCharge.map((debt) => (
              <li key={debt.id}>
                <Link
                  href={`/cobro/?id=${encodeURIComponent(debt.chargeId ?? "")}`}
                  className={cx(CLASE_FILA, "flex-wrap pl-3")}
                >
                  <span className="grid min-w-32 flex-1 justify-items-start gap-1">
                    <span className="text-nombre break-words">{debt.concept}</span>
                    <PastillaEstado tono="espera">Cobro enviado</PastillaEstado>
                  </span>
                  <Money cents={debt.amountCents} />
                  <ChevronRight className="size-5 shrink-0 text-tinta" strokeWidth={TRAZO} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pt-5" aria-labelledby="por-cobrar">
        <h3 id="por-cobrar" className="pb-2 text-etiqueta text-tinta-suave">
          Por cobrar
        </h3>
        {open.length === 0 ? (
          <EmptyState title={inCharge.length > 0 ? "Todo está en cobro" : "No debe nada"}>
            {inCharge.length > 0
              ? "Cuando el cliente pague, aquí se verá al corriente."
              : "Anota un fiado cuando se lleve algo."}
          </EmptyState>
        ) : (
          <ul className="grid gap-2">
            {open.map((debt, index) => {
              const checked = !excluded.has(debt.id);
              return (
                <li
                  key={debt.id}
                  className="grid animate-rise"
                  style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
                >
                  <label className={cx(CLASE_FILA, "cursor-pointer flex-wrap pl-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-tinta")}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(debt.id)}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden
                      className={cx(
                        "grid size-7 shrink-0 place-items-center rounded-radio-sm",
                        checked
                          ? "bg-tinta text-fondo"
                          : "border-(length:--borde-ancho) border-borde-fuerte text-fondo",
                      )}
                    >
                      <Check className="size-4" strokeWidth={4} />
                    </span>
                    <span className="grid min-w-32 flex-1">
                      <span className="text-nombre break-words">{debt.concept}</span>
                      <span className="text-nota text-tinta-suave">{relativeDay(debt.createdAt)}</span>
                    </span>
                    <Money cents={debt.amountCents} />
                  </label>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setCancelling(debt)}
                      aria-label={`Cancelar la nota ${debt.concept}`}
                      className={`${CLASE_ENLACE} justify-self-start pl-3`}
                    >
                      Cancelar nota
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {closed.length > 0 && (
        <section className="pt-5" aria-labelledby="historial">
          <h3 id="historial" className="pb-2 text-etiqueta text-tinta-suave">
            {isOwner ? "Historial" : "Pagado hace poco"}
          </h3>
          <ul className="divide-y-(length:--borde-ancho) divide-borde rounded-radio border-(length:--borde-ancho) border-borde">
            {closed.map((debt) => (
              <li key={debt.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                <span className="grid min-w-32 flex-1">
                  <span className="break-words">{debt.concept}</span>
                  <span className="text-nota text-tinta-suave">
                    {relativeDay(debt.closedAt ?? debt.createdAt)}
                  </span>
                </span>
                <span className="grid justify-items-end gap-1">
                  <Money
                    cents={debt.amountCents}
                    className={cx(debt.status === "CANCELLED" && "text-tinta-suave line-through")}
                  />
                  {debt.status === "PAID" ? (
                    <PastillaEstado tono="corriente">Pagado</PastillaEstado>
                  ) : (
                    <PastillaEstado tono="neutral">Cancelado</PastillaEstado>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {open.length > 0 && (
        <>
          <div className="h-28" aria-hidden />
          <div className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t-(length:--borde-ancho) border-borde bg-fondo pt-3 lateral:left-(--ancho-lateral)">
            <div className="ancho-contenido px-5">
              <BotonPrincipal disabled={selected.length === 0} onClick={() => setCharging(true)}>
                {selected.length === 0
                  ? "Elige qué cobrar"
                  : selected.length === open.length
                    ? `Cobrar ${formatCents(selectedCents)}`
                    : `Cobrar solo ${formatCents(selectedCents)}`}
              </BotonPrincipal>
            </div>
          </div>
        </>
      )}

      <NewDebtSheet
        open={noting}
        customer={customer}
        onClose={() => setNoting(false)}
        onRecorded={(debt) => {
          setNoting(false);
          toast(`Fiado anotado: ${formatCents(debt.amountCents)}`);
          void account.reload();
        }}
      />
      <ChargeSheet
        open={charging}
        customer={customer}
        debtIds={selected.map((debt) => debt.id)}
        amountCents={selectedCents}
        onClose={() => {
          setCharging(false);
          void account.reload();
        }}
        onCreated={(charge) => router.push(`/cobro/?id=${encodeURIComponent(charge.id)}`)}
      />
      <CancelDebtSheet
        debt={cancelling}
        onClose={() => setCancelling(null)}
        onCancelled={() => {
          setCancelling(null);
          toast("Nota cancelada");
          void account.reload();
        }}
      />
    </>
  );
}

function CancelDebtSheet({
  debt,
  onClose,
  onCancelled,
}: {
  debt: Debt | null;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const { api } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const cancel = async () => {
    if (!debt || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/debts/${encodeURIComponent(debt.id)}/cancel`, { method: "POST", body: {} });
      onCancelled();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={debt !== null}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title="¿Cancelar esta nota?"
      description="Deja de contar en lo que debe el cliente. No se puede deshacer."
    >
      {debt && (
        <div className="grid gap-3">
          <p className="flex flex-wrap items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
            <span className="min-w-32 flex-1 text-nombre break-words">{debt.concept}</span>
            <Money cents={debt.amountCents} />
          </p>
          <ErrorNote error={error} />
          <BotonPrincipal busy={busy} onClick={() => void cancel()}>
            Cancelar la nota de {formatCents(debt.amountCents)}
          </BotonPrincipal>
          <BotonSecundario onClick={onClose}>Conservar la nota</BotonSecundario>
        </div>
      )}
    </Sheet>
  );
}
