"use client";

import { BadgeCheck, Check, ChevronRight, HandCoins, NotebookPen, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Pill } from "@/components/ui/Pill";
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
    <AppShell back="/" title="Cuenta">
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
      <section className="flex animate-rise items-center gap-4 pt-2 pb-5">
        <Avatar name={customer.name} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-2xl leading-tight font-semibold tracking-tight">
            {customer.name}
          </h2>
          <p className="text-sm text-muted">{customer.phone ?? customer.phoneMasked}</p>
          <div className="mt-1.5">
            {customer.owes ? (
              isOwner && customer.balanceCents !== undefined ? (
                <p className="text-amber-ink">
                  <span className="text-sm font-semibold">Debe </span>
                  <Money cents={customer.balanceCents} className="text-xl font-semibold" />
                </p>
              ) : (
                <Pill tone="amber">Debe</Pill>
              )
            ) : (
              <Pill tone="ok" icon={<BadgeCheck className="size-3.5" aria-hidden />}>
                Al corriente
              </Pill>
            )}
          </div>
        </div>
      </section>

      <Button
        variant="secondary"
        block
        onClick={() => setNoting(true)}
        icon={<Plus className="size-5" aria-hidden />}
      >
        Anotar fiado
      </Button>

      {inCharge.length > 0 && (
        <section className="mt-6 animate-rise" aria-labelledby="en-cobro">
          <h3 id="en-cobro" className="mb-2 text-sm font-bold tracking-wide text-muted uppercase">
            En cobro
          </h3>
          <ul className="grid gap-2">
            {inCharge.map((debt) => (
              <li key={debt.id}>
                <Link
                  href={`/cobro/?id=${encodeURIComponent(debt.chargeId ?? "")}`}
                  className="flex items-center gap-3 rounded-3xl border border-amber/50 bg-amber-soft p-4 text-amber-ink transition-transform active:scale-[0.985]"
                >
                  <span className="relative grid size-3 shrink-0 place-items-center" aria-hidden>
                    <span className="absolute size-3 animate-ring rounded-full bg-amber" />
                    <span className="size-2.5 rounded-full bg-amber" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{debt.concept}</span>
                    <span className="block text-sm opacity-80">Esperando el pago. Ver cobro</span>
                  </span>
                  <Money cents={debt.amountCents} className="font-semibold" />
                  <ChevronRight className="size-5 shrink-0" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-6" aria-labelledby="por-cobrar">
        <h3 id="por-cobrar" className="mb-2 text-sm font-bold tracking-wide text-muted uppercase">
          Por cobrar
        </h3>
        {open.length === 0 ? (
          <EmptyState
            icon={<BadgeCheck className="size-7" aria-hidden />}
            title={inCharge.length > 0 ? "Todo está en cobro" : "No debe nada"}
          >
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
                  className="flex animate-rise items-stretch gap-2"
                  style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
                >
                  <label
                    className={cx(
                      "flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-3xl border bg-surface p-4 shadow-card transition-colors duration-150",
                      checked ? "border-brand" : "border-line",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(debt.id)}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden
                      className={cx(
                        "grid size-7 shrink-0 place-items-center rounded-full border-2 transition-all duration-150 peer-focus-visible:ring-4 peer-focus-visible:ring-brand/30",
                        checked ? "border-brand bg-brand text-on-brand" : "border-line text-transparent",
                      )}
                    >
                      <Check className="size-4" strokeWidth={3} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{debt.concept}</span>
                      <span className="block text-sm text-muted">{relativeDay(debt.createdAt)}</span>
                    </span>
                    <Money cents={debt.amountCents} className="text-lg font-semibold" />
                  </label>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setCancelling(debt)}
                      aria-label={`Cancelar la deuda ${debt.concept}`}
                      className="grid w-12 shrink-0 place-items-center rounded-3xl border border-line bg-surface text-muted transition-colors hover:text-danger"
                    >
                      <Trash2 className="size-5" aria-hidden />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {closed.length > 0 && (
        <section className="mt-6" aria-labelledby="historial">
          <h3 id="historial" className="mb-2 text-sm font-bold tracking-wide text-muted uppercase">
            {isOwner ? "Historial" : "Pagado hace poco"}
          </h3>
          <ul className="divide-y divide-line rounded-3xl border border-line bg-surface">
            {closed.map((debt) => (
              <li key={debt.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{debt.concept}</span>
                  <span className="block text-sm text-muted">
                    {relativeDay(debt.closedAt ?? debt.createdAt)}
                  </span>
                </span>
                <Money
                  cents={debt.amountCents}
                  className={cx("font-semibold", debt.status === "CANCELLED" && "line-through opacity-60")}
                />
                {debt.status === "PAID" ? (
                  <Pill tone="ok">Pagada</Pill>
                ) : (
                  <Pill tone="neutral">Cancelada</Pill>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {open.length > 0 && (
        <>
          <div className="h-28" aria-hidden />
          <div className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface/90 px-4 pt-3 backdrop-blur-md">
            <div className="mx-auto max-w-xl">
              <Button
                variant="amber"
                size="lg"
                block
                disabled={selected.length === 0}
                onClick={() => setCharging(true)}
                icon={<HandCoins className="size-5" aria-hidden />}
              >
                {selected.length === 0
                  ? "Elige qué cobrar"
                  : `Cobrar ${formatCents(selectedCents)}`}
              </Button>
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
          toast("Deuda cancelada");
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
      title="¿Cancelar esta deuda?"
      description="Deja de contar en lo que debe el cliente. No se puede deshacer."
    >
      {debt && (
        <div className="grid gap-4">
          <p className="flex items-center gap-3 rounded-3xl bg-surface-2 p-4">
            <NotebookPen className="size-5 shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-semibold">{debt.concept}</span>
            <Money cents={debt.amountCents} className="text-lg font-semibold" />
          </p>
          <ErrorNote error={error} />
          <div className="grid grid-cols-2 gap-3">
            <Button variant="secondary" onClick={onClose}>
              Conservar
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void cancel()}>
              Sí, cancelar
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
