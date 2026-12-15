"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { Buscador } from "@/components/ui/Buscador";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA, FilaCliente } from "@/components/ui/FilaCliente";
import { Filtro } from "@/components/ui/Filtro";
import { Money } from "@/components/ui/Money";
import { TarjetaPorCobrar } from "@/components/ui/TarjetaPorCobrar";
import { useToast } from "@/components/ui/Toasts";
import { TourCard } from "@/features/demo/TourCard";
import { DisputesSection } from "@/features/dudas/DisputesSection";
import { TodaySection } from "@/features/diadepago/TodaySection";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { PrimerosPasos } from "@/features/tiendas/PrimerosPasos";
import { creditLimitsOn, creditOf, creditPillText } from "@/lib/credit";
import { useAddCustomerRequest } from "@/lib/addCustomer";
import { completeTourStep } from "@/lib/demo";
import { formatCents, parsePesos } from "@/lib/money";
import { normalizeText, parseQuickDebt } from "@/lib/quick";
import type { Customer, Debt } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { NewCustomerSheet } from "./NewCustomerSheet";
import { DEFAULT_CONCEPT, NewDebtSheet } from "./NewDebtSheet";

type Filter = "all" | "owing" | "clear";
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "Todos"],
  ["owing", "Deben"],
  ["clear", "Al corriente"],
];

/** Libreta: quién debe y quién está al corriente. Su acción es anotar un fiado. */
export function CustomersScreen() {
  const [noting, setNoting] = useState(false);
  return (
    <AppShell
      wide
      floating={
        <BotonPrincipal
          className="lateral:min-h-flotante lateral:w-auto"
          onClick={() => setNoting(true)}
          icon={<Plus className="size-5 shrink-0" strokeWidth={3.6} aria-hidden />}
        >
          Anotar fiado
        </BotonPrincipal>
      }
    >
      <Customers noting={noting} setNoting={setNoting} />
    </AppShell>
  );
}

function Customers({
  noting,
  setNoting,
}: {
  noting: boolean;
  setNoting: (noting: boolean) => void;
}) {
  const { api, isOwner, me } = useSession();
  const limitsOn = creditLimitsOn(me);
  const limitNote = (customer: Customer) => {
    const credit = creditOf(customer, limitsOn);
    return credit?.near ? creditPillText(credit) : null;
  };
  const { revision } = useMostrador();
  const router = useRouter();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  // «Agregar cliente» pedido desde otra pantalla u hoja (el aviso del cliente de ejemplo).
  useAddCustomerRequest(setAdding);

  const customers = useResource(
    "customers",
    () => api<{ customers: Customer[] }>("/api/customers").then((body) => body.customers),
    revision,
  );

  const all = customers.data;
  const failed = Boolean(customers.error) && !all;
  const pending = failed ? "No se pudo cargar" : "Cargando la libreta…";
  const quick = useMemo(() => parseQuickDebt(query), [query]);
  const quickCents = quick ? parsePesos(quick.amountText) : null;
  const [quickBusy, setQuickBusy] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<unknown>(null);

  // Mismo alta de fiado que la hoja; aquí los datos salen de lo escrito.
  const noteQuick = async (customer: Customer) => {
    if (!quick || quickCents === null || quickBusy) return;
    setQuickBusy(customer.id);
    setQuickError(null);
    try {
      const { debt } = await api<{ debt: Debt }>("/api/debts", {
        method: "POST",
        body: {
          customerId: customer.id,
          concept: quick.concept || DEFAULT_CONCEPT,
          amountCents: quickCents,
        },
      });
      toast(`Fiado anotado: ${formatCents(debt.amountCents)} a ${customer.name}`);
      completeTourStep("anotar");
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
    // Con acceso rápido ("chela 45 pan") la lista se filtra solo por el nombre.
    const needle = normalizeText((quick?.name ?? query).trim());
    return (all ?? []).filter(
      (customer) =>
        (filter === "all" || (filter === "owing") === customer.owes) &&
        (needle === "" ||
          normalizeText(customer.name).includes(needle) ||
          customer.phoneMasked.includes(needle)),
    );
  }, [all, query, filter, quick?.name]);

  // Acción secundaria: va al final de la lista, a la izquierda.
  const addCustomer = (
    <button type="button" onClick={() => setAdding(true)} className={CLASE_ENLACE}>
      <Plus className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
      Agregar cliente
    </button>
  );

  return (
    <div className="grid gap-3 apaisado:min-[740px]:grid-cols-[18rem_minmax(0,1fr)] apaisado:items-start apaisado:gap-x-5 escritorio:grid-cols-[22rem_minmax(0,1fr)] escritorio:items-start escritorio:gap-x-8">
      <h1 className="sr-only">Libreta</h1>

      {/* En escritorio el total, el buscador y los filtros se quedan a la vista junto a la lista. */}
      <div className="grid gap-3 escritorio:sticky escritorio:top-[calc(var(--alto-franja)+var(--espacio-5))]">
        <TourCard />
        <PrimerosPasos customers={all} onAddCustomer={() => setAdding(true)} />
        <div className="animate-rise pb-1.5">
          {isOwner ? (
            <TarjetaPorCobrar
              etiqueta="Por cobrar"
              resumen={
                all ? `${owing.length} de ${all.length} clientes deben` : pending
              }
            >
              {all ? (
                <Money
                  ajustar
                  size="grande"
                  cents={owing.reduce((sum, customer) => sum + customer.balanceCents, 0)}
                />
              ) : (
                <span className="text-cifra-grande">–</span>
              )}
            </TarjetaPorCobrar>
          ) : (
            <TarjetaPorCobrar
              etiqueta="Clientes que deben"
              resumen={all ? `de ${all.length} en la libreta` : pending}
            >
              <span className="text-cifra-grande">{all ? owing.length : "–"}</span>
            </TarjetaPorCobrar>
          )}
        </div>

        <Buscador
          label="Buscar cliente o anotar de prisa"
          placeholder="Busca o anota: chela 45 pan"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        {quick && quickCents !== null && all && (
          <div className="grid animate-fade gap-2" aria-live="polite">
            {visible.length === 0 ? (
              <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
                Nadie en la libreta se llama «{quick.name}». Revisa el nombre.
              </p>
            ) : (
              visible.slice(0, 3).map((customer) => (
                <BotonSecundario
                  key={customer.id}
                  busy={quickBusy === customer.id}
                  disabled={quickBusy !== null}
                  onClick={() => void noteQuick(customer)}
                >
                  Anotar {formatCents(quickCents)}
                  {quick.concept && ` de ${quick.concept}`} a {customer.name}
                </BotonSecundario>
              ))
            )}
            <ErrorNote error={quickError} />
          </div>
        )}

        <div role="group" aria-label="Filtrar clientes" className="flex flex-wrap gap-2 pb-1">
          {FILTERS.map(([value, label]) => (
            <Filtro key={value} selected={filter === value} onClick={() => setFilter(value)}>
              {label}
            </Filtro>
          ))}
        </div>
      </div>

      <div className="grid gap-3">
        {/* Si la libreta no cargó, su error ya lo dice: «Hoy cobran» no lo repite. */}
        {/* Lo que pide atención va primero: las dudas, luego a quién le toca hoy. */}
        {all && (
          <DisputesSection
            expected={all.reduce((sum, customer) => sum + customer.disputedCount, 0)}
          />
        )}
        {!failed && <TodaySection />}
        {all && all.length > 0 && (
          <h2 className="pt-1 text-etiqueta text-tinta-suave">Todos los clientes</h2>
        )}
        {customers.loading && <ListSkeleton />}
        {failed && (
          <LoadError error={customers.error} onRetry={() => void customers.reload()} />
        )}
        {all && all.length === 0 && (
          <EmptyState title="La libreta está en blanco">
            Agrega a tu primer cliente para anotarle un fiado.
          </EmptyState>
        )}
        {all && all.length > 0 && visible.length === 0 && (
          <EmptyState title="Sin resultados">
            Nadie coincide con esa búsqueda o filtro. Si es nuevo, agrégalo a la libreta.
          </EmptyState>
        )}

        <ul className="grid gap-2">
          {visible.map((customer, index) => (
            <li
              key={customer.id}
              className="animate-rise"
              style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
            >
              <Link href={`/cliente/?id=${encodeURIComponent(customer.id)}`} className={CLASE_FILA}>
                <FilaCliente
                  name={customer.name}
                  note={customer.phoneMasked}
                  owes={customer.owes}
                  balanceCents={customer.balanceCents}
                  limitNote={limitNote(customer)}
                />
              </Link>
            </li>
          ))}
        </ul>

        {all && <div>{addCustomer}</div>}
      </div>

      <NewDebtSheet
        open={noting}
        customer={null}
        customers={all}
        onClose={() => {
          setNoting(false);
          // La dueña pudo cambiar un límite desde la hoja sin anotar nada.
          void customers.reload();
        }}
        onAddCustomer={() => setAdding(true)}
        onRecorded={(debt, customer) => {
          setNoting(false);
          toast(`Fiado anotado: ${formatCents(debt.amountCents)} a ${customer.name}`);
          void customers.reload();
        }}
      />
      <NewCustomerSheet
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(customer) => {
          setAdding(false);
          toast(`${customer.name} ya está en la libreta`);
          router.push(`/cliente/?id=${encodeURIComponent(customer.id)}`);
        }}
      />
    </div>
  );
}
