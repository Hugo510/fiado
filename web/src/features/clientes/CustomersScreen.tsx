"use client";

import { ChevronRight, NotebookPen, Plus, Search, UsersRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Pill } from "@/components/ui/Pill";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import type { Customer } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { NewCustomerSheet } from "./NewCustomerSheet";

type Filter = "all" | "owing" | "clear";
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "Todos"],
  ["owing", "Deben"],
  ["clear", "Al corriente"],
];

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Pantalla principal: quién debe y quién está al corriente. */
export function CustomersScreen() {
  return (
    <AppShell>
      <Customers />
    </AppShell>
  );
}

function Customers() {
  const { api, me, isOwner } = useSession();
  const { revision } = useMostrador();
  const router = useRouter();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);

  const customers = useResource(
    "customers",
    () => api<{ customers: Customer[] }>("/api/customers").then((body) => body.customers),
    revision,
  );

  const all = customers.data;
  const owing = useMemo(() => (all ?? []).filter((customer) => customer.owes), [all]);
  const visible = useMemo(() => {
    const needle = normalize(query.trim());
    return (all ?? []).filter(
      (customer) =>
        (filter === "all" || (filter === "owing") === customer.owes) &&
        (needle === "" ||
          normalize(customer.name).includes(needle) ||
          customer.phoneMasked.includes(needle)),
    );
  }, [all, query, filter]);

  return (
    <>
      <header className="pt-safe pb-4">
        <p className="flex items-center gap-2 pt-3 text-sm font-semibold text-muted">
          <NotebookPen className="size-4 text-brand" aria-hidden />
          {me?.store.name}
        </p>
        <h1 className="font-display text-[2rem] leading-tight font-semibold tracking-tight">
          Libreta
        </h1>
      </header>

      <section
        aria-label="Resumen"
        className="relative animate-rise overflow-hidden rounded-[28px] bg-brand p-5 text-on-brand shadow-card"
      >
        <span
          aria-hidden
          className="absolute -top-10 -right-8 size-40 rounded-full bg-amber/25 blur-2xl"
        />
        {isOwner ? (
          <>
            <p className="text-sm font-semibold opacity-85">Por cobrar</p>
            {all ? (
              <Money
                split
                cents={owing.reduce((sum, customer) => sum + (customer.balanceCents ?? 0), 0)}
                className="block text-[2.6rem] leading-none font-semibold"
              />
            ) : (
              <span className="mt-1 block h-10 w-40 animate-pulse rounded-xl bg-white/20" />
            )}
          </>
        ) : (
          <>
            <p className="text-sm font-semibold opacity-85">Clientes que deben</p>
            <p className="font-money text-[2.6rem] leading-none font-semibold">
              {all ? owing.length : "–"}
            </p>
          </>
        )}
        <p className="mt-2 text-sm opacity-85">
          {all
            ? isOwner
              ? `${owing.length} de ${all.length} clientes deben`
              : `de ${all.length} en la libreta`
            : "Cargando la libreta…"}
        </p>
      </section>

      <div className="sticky top-0 z-10 -mx-4 mt-4 grid gap-3 bg-paper/90 px-4 py-3 backdrop-blur-md">
        <label className="flex min-h-12 items-center gap-2 rounded-2xl border border-line bg-surface px-4 focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/15">
          <Search className="size-5 text-muted" aria-hidden />
          <span className="sr-only">Buscar cliente</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar por nombre"
            className="min-w-0 flex-1 bg-transparent py-2.5 outline-none"
            enterKeyHint="search"
          />
        </label>
        <div role="group" aria-label="Filtrar clientes" className="flex gap-2">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cx(
                "min-h-10 rounded-full px-4 text-sm font-semibold transition-colors duration-150",
                filter === value
                  ? "bg-ink text-paper"
                  : "border border-line bg-surface text-muted hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {customers.loading && <ListSkeleton />}
      {customers.error && !all && (
        <LoadError error={customers.error} onRetry={() => void customers.reload()} />
      )}
      {all && all.length === 0 && (
        <EmptyState
          icon={<UsersRound className="size-7" aria-hidden />}
          title="La libreta está en blanco"
          action={
            <Button onClick={() => setAdding(true)} icon={<Plus className="size-5" aria-hidden />}>
              Agregar el primer cliente
            </Button>
          }
        >
          Da de alta a tu primer cliente para anotarle un fiado.
        </EmptyState>
      )}
      {all && all.length > 0 && visible.length === 0 && (
        <EmptyState icon={<Search className="size-7" aria-hidden />} title="Sin resultados">
          Nadie coincide con esa búsqueda o filtro.
        </EmptyState>
      )}

      <ul className="grid gap-2.5">
        {visible.map((customer, index) => (
          <li
            key={customer.id}
            className="animate-rise"
            style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
          >
            <Link
              href={`/cliente/?id=${encodeURIComponent(customer.id)}`}
              className="flex items-center gap-3 rounded-3xl border border-line bg-surface p-3.5 shadow-card transition-transform duration-150 active:scale-[0.985]"
            >
              <Avatar name={customer.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{customer.name}</span>
                <span className="block text-sm text-muted">{customer.phoneMasked}</span>
              </span>
              {customer.owes ? (
                isOwner && customer.balanceCents !== undefined ? (
                  <Money cents={customer.balanceCents} className="text-lg font-semibold text-amber-ink" />
                ) : (
                  <Pill tone="amber">Debe</Pill>
                )
              ) : (
                <Pill tone="ok">Al corriente</Pill>
              )}
              <ChevronRight className="size-5 shrink-0 text-muted" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>

      {all && all.length > 0 && (
        <Button
          size="lg"
          onClick={() => setAdding(true)}
          icon={<Plus className="size-5" aria-hidden />}
          className="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 rounded-full! shadow-float! sm:right-[calc(50%-17rem)]"
        >
          Cliente
        </Button>
      )}

      <NewCustomerSheet
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(customer) => {
          setAdding(false);
          toast(`${customer.name} ya está en la libreta`);
          router.push(`/cliente/?id=${encodeURIComponent(customer.id)}`);
        }}
      />
    </>
  );
}
