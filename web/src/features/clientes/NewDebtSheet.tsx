"use client";

import { completeTourStep } from "@/lib/demo";
import { Check, Plus } from "lucide-react";
import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { BotonPrincipal, BotonSecundario, TRAZO } from "@/components/ui/botones";
import { Buscador } from "@/components/ui/Buscador";
import { EmptyState, ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { CLASE_FILA, FilaCliente } from "@/components/ui/FilaCliente";
import { Filtro } from "@/components/ui/Filtro";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { CifraCaptura } from "@/components/ui/CifraCaptura";
import { TecladoMontos } from "@/components/ui/TecladoMontos";
import { useSession } from "@/features/sesion/SessionProvider";
import { amountKeyFromKeyboard, pressAmountKey, type AmountKey } from "@/lib/amount";
import { creditLimitsOn, creditOf } from "@/lib/credit";
import { cx } from "@/lib/cx";
import { formatCents, parsePesos } from "@/lib/money";
import { normalizeText } from "@/lib/quick";
import type { Customer, Debt } from "@/lib/types";
import { CreditLimitSheet } from "./CreditLimitSheet";

const QUICK_CONCEPTS = ["Pan", "Abarrotes", "Refrescos", "Tortillas", "Lácteos", "Botanas"];
/** Lo que dice la nota cuando no se elige qué se lleva: en mostrador lo urgente es el monto. */
export const DEFAULT_CONCEPT = "Fiado";
/** Lo que dura el «Anotado en la libreta» antes de cerrar la hoja. */
const SAVED_MS = 700;

interface Props {
  readonly open: boolean;
  /** A quién se le anota. Sin cliente, la hoja pregunta primero a quién. */
  readonly customer: Customer | null;
  /** La libreta, para elegir cliente cuando no viene uno. */
  readonly customers?: readonly Customer[];
  readonly onClose: () => void;
  readonly onRecorded: (debt: Debt, customer: Customer) => void;
  /** Si a quien se busca no está en la libreta. */
  readonly onAddCustomer?: () => void;
}

/** Anotar un fiado: el monto manda, se captura con el teclado propio y el concepto con un toque. */
export function NewDebtSheet({
  open,
  customer,
  customers,
  onClose,
  onRecorded,
  onAddCustomer,
}: Props) {
  const { api, isOwner, me } = useSession();
  // El cliente como quedó tras cambiarle el límite aquí mismo.
  const [changed, setChanged] = useState<Customer | null>(null);
  const [raising, setRaising] = useState(false);
  const [picked, setPicked] = useState<Customer | null>(null);
  const [query, setQuery] = useState("");
  const [buffer, setBuffer] = useState("");
  const [concept, setConcept] = useState("");
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const chosen = customer ?? picked;
  const target = changed && chosen && changed.id === chosen.id ? changed : chosen;
  const cents = parsePesos(buffer);
  const what = concept.trim();
  const credit = target ? creditOf(target, creditLimitsOn(me)) : null;
  const overLimit = credit !== null && (cents ?? 0) > credit.availableCents;
  const ready = target !== null && cents !== null && !overLimit;

  const reset = () => {
    setPicked(null);
    setChanged(null);
    setQuery("");
    setBuffer("");
    setConcept("");
    setOther(false);
    setSaved(false);
    setError(null);
  };
  const close = () => {
    reset();
    onClose();
  };

  const press = (key: AmountKey) => {
    setBuffer((current) => pressAmountKey(current, key));
    setError(null);
  };
  // Con teclado físico se escribe igual, sin enfocar ningún campo.
  const onKeyDown = (event: KeyboardEvent) => {
    const element = event.target as HTMLElement;
    if (element.tagName === "INPUT" || event.metaKey || event.ctrlKey || event.altKey) return;
    const key = amountKeyFromKeyboard(event.key);
    if (!key) return;
    event.preventDefault();
    press(key);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy || saved || !target) return;
    setBusy(true);
    setError(null);
    try {
      const { debt } = await api<{ debt: Debt }>("/api/debts", {
        method: "POST",
        body: { customerId: target.id, concept: what || DEFAULT_CONCEPT, amountCents: cents },
      });
      setSaved(true);
      completeTourStep("anotar");
      window.setTimeout(() => {
        reset();
        onRecorded(debt, target);
      }, SAVED_MS);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const matches = useMemo(() => {
    const needle = normalizeText(query.trim());
    return (customers ?? []).filter(
      (each) => needle === "" || normalizeText(each.name).includes(needle),
    );
  }, [customers, query]);

  if (!target) {
    return (
      <Sheet open={open} onClose={close} title="Anotar fiado" description="¿A quién le anotas?">
        <div className="grid gap-3">
          <Buscador
            label="Buscar cliente"
            placeholder="Busca por nombre"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {matches.length === 0 && (
            <EmptyState
              title={customers?.length ? "Nadie con ese nombre" : "La libreta está en blanco"}
            >
              Agrega al cliente para anotarle su fiado.
            </EmptyState>
          )}
          <ul className="grid gap-2">
            {matches.map((each) => (
              <li key={each.id}>
                <button type="button" onClick={() => setPicked(each)} className={CLASE_FILA}>
                  <FilaCliente
                    name={each.name}
                    note={each.phoneMasked}
                    owes={each.owes}
                    balanceCents={each.balanceCents}
                  />
                </button>
              </li>
            ))}
          </ul>
          {onAddCustomer && (
            <BotonSecundario
              onClick={() => {
                close();
                onAddCustomer();
              }}
              icon={<Plus className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              Agregar cliente
            </BotonSecundario>
          )}
        </div>
      </Sheet>
    );
  }

  const balance = target.balanceCents;
  const chip = (
    <>
      <Avatar name={target.name} small />
      <span className="min-w-0 text-cuerpo font-extrabold break-words">{target.name}</span>
      {balance > 0 && (
        <span className="shrink-0 text-nota text-tinta-suave">debe {formatCents(balance)}</span>
      )}
    </>
  );
  const chipClass =
    "inline-flex min-h-toque max-w-full items-center gap-2 self-center rounded-radio border-(length:--borde-ancho) border-borde bg-fondo py-1 pr-3 pl-1.5 text-left";

  return (
    <>
      <Sheet open={open} onClose={close} title="Anotar fiado" fill>
        <form
          onSubmit={submit}
          onKeyDown={onKeyDown}
          className="flex flex-1 flex-col apaisado:grid apaisado:grid-cols-2 apaisado:content-center apaisado:gap-x-5"
        >
          <div className="flex flex-1 flex-col apaisado:col-start-1">
            {customer ? (
              <p className={chipClass}>{chip}</p>
            ) : (
              <button
                type="button"
                onClick={() => setPicked(null)}
                className={cx(chipClass, "relieve relieve-sm")}
              >
                {/* El nombre accesible empieza con lo que hace y sigue con lo que se ve. */}
                <span className="sr-only">Cambiar de cliente:</span>
                {chip}
              </button>
            )}

            <div className="@container flex flex-1 flex-col items-center justify-center gap-2 py-3 apaisado:py-1">
              <CifraCaptura buffer={buffer} label="Monto" />
              {/* Sin monto no hay nada que sumar: la pastilla aparece con la primera cifra. */}
              <p
                className={cx(
                  "inline-flex min-h-8 items-center gap-1 rounded-total bg-amarillo-tenue px-3 text-etiqueta text-tinta",
                  !cents && "invisible",
                )}
              >
                Quedará debiendo <Money cents={balance + (cents ?? 0)} className="text-etiqueta" />
              </p>
              {/* El límite se ve mientras se escribe: lo que le queda ya con esta nota. */}
              {credit && (
                <p
                  role="status"
                  className={cx(
                    "text-center text-etiqueta",
                    overLimit ? "font-extrabold text-paprika" : "text-tinta-suave",
                  )}
                >
                  {overLimit
                    ? `Pasa el límite. Le quedan ${formatCents(credit.availableCents)}`
                    : `Le quedan ${formatCents(credit.availableCents - (cents ?? 0))}`}
                </p>
              )}
              {credit && overLimit && isOwner && (
                <button
                  type="button"
                  onClick={() => setRaising(true)}
                  className="min-h-toque px-3 text-etiqueta font-extrabold underline underline-offset-4"
                >
                  Subir el límite
                </button>
              )}
            </div>
          </div>

          <div className="apaisado:col-start-1">
            <div
              role="group"
              aria-label="¿Qué se lleva?"
              className="flex flex-wrap justify-center gap-2 pt-1 pb-2"
            >
              {QUICK_CONCEPTS.map((quick) => (
                <Filtro
                  key={quick}
                  selected={!other && concept === quick}
                  className="px-2.5!"
                  onClick={() => {
                    setOther(false);
                    // Tocar otra vez el elegido lo quita: el concepto es opcional.
                    setConcept(!other && concept === quick ? "" : quick);
                  }}
                >
                  {quick}
                </Filtro>
              ))}
              <Filtro
                selected={other}
                className="px-2.5!"
                onClick={() => {
                  setOther(!other);
                  setConcept("");
                }}
              >
                Otro
              </Filtro>
            </div>
            {other && (
              <div className="pt-2">
                <Field
                  label="¿Qué se lleva?"
                  value={concept}
                  onChange={(event) => setConcept(event.target.value)}
                  maxLength={80}
                  autoComplete="off"
                  placeholder="Por ejemplo, despensa de la semana"
                  hint={`Si lo dejas vacío, la nota dirá «${DEFAULT_CONCEPT}».`}
                  enterKeyHint="done"
                />
              </div>
            )}
          </div>

          {/* Con el teléfono acostado el teclado pasa a la derecha y todo cabe sin deslizar. */}
          <div className="pt-3 apaisado:col-start-2 apaisado:row-span-3 apaisado:row-start-1 apaisado:self-center apaisado:pt-0">
            <TecladoMontos onKey={press} inCents={buffer.includes(".")} />
          </div>

          <div className="grid gap-2 pt-4 apaisado:col-start-1 apaisado:pt-2">
            <ErrorNote error={error} />
            {!ready && !saved && !overLimit && (
              <p className="text-center text-nota text-tinta-suave">
                Marca el monto. Para centavos, toca «centavos».
              </p>
            )}
            <BotonPrincipal
              type="submit"
              busy={busy}
              disabled={!ready && !saved}
              tono={saved ? "verde" : "paprika"}
              icon={<Check className="size-5 shrink-0" strokeWidth={3.6} aria-hidden />}
            >
              {saved
                ? "Anotado en la libreta"
                : `Anotar ${formatCents(cents ?? 0)}${what ? ` de ${what}` : ""}`}
            </BotonPrincipal>
          </div>
        </form>
      </Sheet>
      {/* La hoja del límite va aparte: un diálogo dentro de otro cierra a los dos. */}
      {isOwner && (
        <CreditLimitSheet
          open={raising}
          customer={target}
          onClose={() => setRaising(false)}
          onSaved={(saved) => {
            setRaising(false);
            setChanged(saved);
            setError(null);
          }}
        />
      )}
    </>
  );
}
