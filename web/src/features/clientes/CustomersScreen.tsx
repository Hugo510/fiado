"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { INPUT_CLASS } from "@/components/ui/Field";
import { Money } from "@/components/ui/Money";
import { Status } from "@/components/ui/Status";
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
  const [adding, setAdding] = useState(false);
  return (
    <AppShell
      footer={
        <Button
          block
          onClick={() => setAdding(true)}
          icon={<Plus className="size-5" aria-hidden />}
        >
          Agregar cliente
        </Button>
      }
    >
      <Customers adding={adding} setAdding={setAdding} />
    </AppShell>
  );
}

function Customers({
  adding,
  setAdding,
}: {
  adding: boolean;
  setAdding: (adding: boolean) => void;
}) {
  const { api, me, isOwner } = useSession();
  const { revision } = useMostrador();
  const router = useRouter();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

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
      <header className="grid gap-2 pb-4">
        <p className="text-nota text-tinta-suave">{me?.store.name}</p>
        <h1 className="text-titular">Libreta</h1>
      </header>

      <section aria-label="Resumen" className="animate-rise pb-4">
        {isOwner ? (
          <>
            <p className="text-etiqueta text-tinta-suave">Por cobrar</p>
            {all ? (
              <Money
                size="xl"
                cents={owing.reduce((sum, customer) => sum + (customer.balanceCents ?? 0), 0)}
                className="block"
              />
            ) : (
              <p className="font-money text-monto-xl text-tinta-suave">–</p>
            )}
          </>
        ) : (
          <>
            <p className="text-etiqueta text-tinta-suave">Clientes que deben</p>
            <p className="font-money text-monto-xl">{all ? owing.length : "–"}</p>
          </>
        )}
        <p className="text-nota text-tinta-suave">
          {all
            ? isOwner
              ? `${owing.length} de ${all.length} clientes deben`
              : `de ${all.length} en la libreta`
            : "Cargando la libreta…"}
        </p>
      </section>

      <div className="grid gap-2 py-4">
        <label className="grid gap-2">
          <span className="text-etiqueta">Buscar cliente</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Por nombre"
            className={INPUT_CLASS}
            enterKeyHint="search"
          />
        </label>
        <div role="group" aria-label="Filtrar clientes" className="flex flex-wrap gap-2">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cx(
                "min-h-toque flex-1 rounded-radio border px-2 text-etiqueta",
                filter === value
                  ? "border-tinta border-2 text-tinta"
                  : "border-renglon-fuerte font-normal text-tinta-suave",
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
        <EmptyState title="La libreta está en blanco">
          Agrega a tu primer cliente para anotarle un fiado.
        </EmptyState>
      )}
      {all && all.length > 0 && visible.length === 0 && (
        <EmptyState title="Sin resultados">Nadie coincide con esa búsqueda o filtro.</EmptyState>
      )}

      <ul className="grid gap-2">
        {visible.map((customer, index) => (
          <li
            key={customer.id}
            className="animate-rise"
            style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
          >
            <Link
              href={`/cliente/?id=${encodeURIComponent(customer.id)}`}
              className="flex min-h-toque flex-wrap items-center gap-x-4 gap-y-2 rounded-radio border border-renglon bg-superficie p-4"
            >
              <span className="min-w-32 flex-1">
                <span className="block break-words font-bold">{customer.name}</span>
                <span className="block text-nota text-tinta-suave">{customer.phoneMasked}</span>
              </span>
              {customer.owes ? (
                <span className="grid justify-items-end">
                  <Status tone="debe">Debe</Status>
                  {isOwner && customer.balanceCents !== undefined && (
                    <Money cents={customer.balanceCents} />
                  )}
                </span>
              ) : (
                <Status tone="pagado">Al corriente</Status>
              )}
              <ChevronRight className="size-5 shrink-0 text-tinta" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>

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
