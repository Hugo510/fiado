"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { INPUT_CLASS } from "@/components/ui/Field";
import { Money } from "@/components/ui/Money";
import { Status } from "@/components/ui/Status";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { formatCents, parsePesos } from "@/lib/money";
import { normalizeText, parseQuickDebt } from "@/lib/quick";
import type { Customer, Debt } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { NewCustomerSheet } from "./NewCustomerSheet";

type Filter = "all" | "owing" | "clear";
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "Todos"],
  ["owing", "Deben"],
  ["clear", "Al corriente"],
];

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
  const quick = useMemo(() => parseQuickDebt(query), [query]);
  const quickCents = quick ? parsePesos(quick.amountText) : null;
  const [quickBusy, setQuickBusy] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<unknown>(null);

  // Mismo alta de fiado que el formulario; aquí los datos salen de lo escrito.
  const noteQuick = async (customer: Customer) => {
    if (!quick || quickCents === null || quickBusy) return;
    setQuickBusy(customer.id);
    setQuickError(null);
    try {
      const { debt } = await api<{ debt: Debt }>("/api/debts", {
        method: "POST",
        body: { customerId: customer.id, concept: quick.concept, amountCents: quickCents },
      });
      toast(`Fiado anotado: ${formatCents(debt.amountCents)} a ${customer.name}`);
      setQuery("");
      void customers.reload();
    } catch (failure) {
      setQuickError(failure);
    } finally {
      setQuickBusy(null);
    }
  };
  const owing = useMemo(() => (all ?? []).filter((customer) => customer.owes), [all]);
  const visible = useMemo(() => {
    // Con acceso rápido ("lupita 45 pan") la lista se filtra solo por el nombre.
    const needle = normalizeText((quick?.name ?? query).trim());
    return (all ?? []).filter(
      (customer) =>
        (filter === "all" || (filter === "owing") === customer.owes) &&
        (needle === "" ||
          normalizeText(customer.name).includes(needle) ||
          customer.phoneMasked.includes(needle)),
    );
  }, [all, query, filter, quick?.name]);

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
            placeholder="Nombre, o «lupita 45 pan»"
            className={INPUT_CLASS}
            enterKeyHint="search"
          />
        </label>
        <p className="text-nota text-tinta-suave">
          Para anotar de prisa escribe a quién, cuánto y qué: «lupita 45 pan».
        </p>
        {quick && quickCents !== null && all && (
          <div className="grid animate-fade gap-2" aria-live="polite">
            {quick.concept === "" ? (
              <p className="text-etiqueta text-tinta">
                Falta decir qué se lleva. Por ejemplo: «{quick.name} {quick.amountText} pan».
              </p>
            ) : visible.length === 0 ? (
              <p className="text-etiqueta text-tinta">
                Nadie en la libreta se llama «{quick.name}». Revisa el nombre.
              </p>
            ) : (
              visible.slice(0, 3).map((customer) => (
                <Button
                  key={customer.id}
                  variant="secondary"
                  block
                  busy={quickBusy === customer.id}
                  disabled={quickBusy !== null}
                  onClick={() => void noteQuick(customer)}
                  className="justify-start py-2 text-left"
                >
                  Anotar {formatCents(quickCents)} de {quick.concept} a {customer.name}
                </Button>
              ))
            )}
            <ErrorNote error={quickError} />
          </div>
        )}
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
