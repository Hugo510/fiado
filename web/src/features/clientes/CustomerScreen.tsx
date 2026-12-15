"use client";

import { CalendarDays, ChevronRight, Gauge, Plus, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Avatar } from "@/components/ui/Avatar";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { CONTROL_ESCONDIDO, FOCO_DENTRO, MarcaCasilla } from "@/components/ui/Casilla";
import { EmptyState, ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { Debe, PastillaEstado } from "@/components/ui/PastillaEstado";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toasts";
import { ChargeSheet } from "@/features/cobros/ChargeSheet";
import { PartialAmountSheet } from "@/features/cobros/PartialAmountSheet";
import { CustomerReceipts } from "@/features/comprobantes/CustomerReceipts";
import { PaydaySheet, PaydaySummary, type PaydayBody } from "@/features/diadepago/PaydaySheet";
import { ResolveDisputeSheet } from "@/features/dudas/ResolveDisputeSheet";
import { SettleOutsideSheet } from "@/features/dudas/SettleOutsideSheet";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { creditLimitsOn, creditOf, creditPillText } from "@/lib/credit";
import { cx } from "@/lib/cx";
import { closedDebtLabel, disputeReasonLabel } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import { relativeDay } from "@/lib/time";
import type { Charge, Customer, Debt } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { CreditLimitSheet } from "./CreditLimitSheet";
import { NewDebtSheet } from "./NewDebtSheet";
import { ShareAccountSheet } from "./ShareAccountSheet";

interface CustomerDebts {
  readonly customer: Customer;
  readonly debts: Debt[];
  /** Sus cobros en curso: lo que apartan no puede entrar en otro cobro. */
  readonly pendingCharges: Charge[];
  /** De esos cobros, los que ya recibieron un pago que está por revisar. */
  readonly heldChargeIds?: readonly string[];
}

const CHANNEL_WAIT: Record<Charge["channel"], string> = {
  QR: "Esperando que escanee el código",
  PUSH: "Cobro enviado a su celular",
  LINK: "Link de pago enviado",
};

/** Cuenta de un cliente: lo que debe, anotar un fiado y cobrar. */
export function CustomerScreen() {
  const id = useSearchParams().get("id");
  // La pantalla se titula con el nombre de pila: «Cuenta» ya nombra otras cosas.
  const [firstName, setFirstName] = useState<string | null>(null);
  return (
    <AppShell back="/" backLabel="Volver a la libreta" title={firstName ?? "Cliente"}>
      {id ? <CustomerAccount id={id} onName={setFirstName} /> : <LoadError error={new Error("Falta el cliente.")} onRetry={() => history.back()} />}
    </AppShell>
  );
}

function CustomerAccount({ id, onName }: { id: string; onName: (firstName: string) => void }) {
  const { api, isOwner, me } = useSession();
  const { revision } = useMostrador();
  const router = useRouter();
  const [settingLimit, setSettingLimit] = useState(false);
  const toast = useToast();
  const account = useResource(
    `customer:${id}`,
    () => api<CustomerDebts>(`/api/customers/${encodeURIComponent(id)}/debts`),
    revision,
  );
  const fullName = account.data?.customer.name;
  useEffect(() => {
    if (fullName) onName(fullName.split(" ")[0]);
  }, [fullName, onName]);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [noting, setNoting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [settingPayday, setSettingPayday] = useState(false);
  const [charging, setCharging] = useState(false);
  const [askingPart, setAskingPart] = useState(false);
  const [partCents, setPartCents] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState<Debt | null>(null);
  const [forgiving, setForgiving] = useState<Debt | null>(null);
  const [settlingOutside, setSettlingOutside] = useState<Debt | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const debts = account.data?.debts;
  const open = useMemo(() => (debts ?? []).filter((debt) => debt.status === "OPEN"), [debts]);
  // Solo lo que no está apartado por un cobro en curso puede entrar en otro.
  const chargeable = useMemo(() => open.filter((debt) => debt.availableCents > 0), [open]);
  const closed = useMemo(() => (debts ?? []).filter((debt) => debt.status !== "OPEN"), [debts]);
  const selected = chargeable.filter((debt) => !excluded.has(debt.id));
  const selectedCents = selected.reduce((sum, debt) => sum + debt.availableCents, 0);

  if (account.loading) return <ListSkeleton rows={4} />;
  if (!account.data) {
    return <LoadError error={account.error} onRetry={() => void account.reload()} />;
  }
  const { customer, pendingCharges } = account.data;
  const held = new Set(account.data.heldChargeIds ?? []);
  const available = customer.availableCents;
  const firstName = customer.name.split(" ")[0];
  const limitsOn = creditLimitsOn(me);
  const credit = creditOf(customer, limitsOn);
  // Si el cliente quitó la duda mientras la hoja estaba abierta, la hoja se cierra sola.
  const resolving = open.find((debt) => debt.id === resolvingId && debt.dispute?.open) ?? null;

  const savePayday = async (body: PaydayBody) => {
    const saved = await api<{ customer: Customer }>(
      `/api/customers/${encodeURIComponent(id)}/payday`,
      { method: "PUT", body },
    );
    setSettingPayday(false);
    toast(saved.customer.payday ? "Día de pago guardado" : "Día de pago quitado");
    void account.reload();
  };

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
            <Money acento cents={customer.balanceCents} className="text-titular" />
            <Debe />
          </p>
        ) : (
          <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
        )}
      </section>

      {credit?.near && (
        <p className="pb-3">
          <PastillaEstado tono="espera">
            {creditPillText(credit)}: le quedan {formatCents(credit.availableCents)}
          </PastillaEstado>
        </p>
      )}

      {customer.disputedCents > 0 && (
        <p className="mb-3 rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
          En duda: {formatCents(customer.disputedCents)}. No entra en ningún cobro hasta que
          revises {customer.disputedCount === 1 ? "la nota" : "las notas"}.
        </p>
      )}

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
          Anotar fiado a {firstName}
        </BotonPrincipal>
      )}

      {pendingCharges.length > 0 && (
        <section className="animate-rise pt-5" aria-labelledby="en-cobro">
          <h3 id="en-cobro" className="pb-2 text-etiqueta text-tinta-suave">
            En cobro
          </h3>
          <ul className="grid gap-2">
            {pendingCharges.map((charge) => (
              <li key={charge.id}>
                <Link
                  // El dinero ya llegó pero no cuadró: el caso lo resuelve el dueño en «Por revisar».
                  href={
                    held.has(charge.id) && isOwner
                      ? "/excepciones/"
                      : `/cobro/?id=${encodeURIComponent(charge.id)}`
                  }
                  className={cx(CLASE_FILA, "flex-wrap pl-3")}
                >
                  <span className="grid min-w-32 flex-1 justify-items-start gap-1">
                    <span className="text-nombre break-words">
                      {charge.kind === "PARTIAL" ? "Abono" : "Cobro de su cuenta"}
                    </span>
                    <PastillaEstado tono="espera">
                      {held.has(charge.id)
                        ? isOwner
                          ? "Llegó un pago por revisar"
                          : "Llegó un pago por revisar: avísale al dueño"
                        : CHANNEL_WAIT[charge.channel]}
                    </PastillaEstado>
                  </span>
                  <Money cents={charge.amountCents} />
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
          <EmptyState title="No debe nada">Anota un fiado cuando se lleve algo.</EmptyState>
        ) : (
          <ul className="grid gap-2">
            {open.map((debt, index) => {
              const inDispute = debt.dispute?.open === true;
              const canCharge = debt.availableCents > 0;
              const checked = canCharge && !excluded.has(debt.id);
              const detail = (
                <>
                  <span className="grid min-w-32 flex-1">
                    <span className="text-nombre break-words">{debt.concept}</span>
                    <span className="text-nota text-tinta-suave">{relativeDay(debt.createdAt)}</span>
                    {debt.reservedCents > 0 && (
                      <span className="pt-1">
                        <PastillaEstado tono="espera">
                          En cobro: {formatCents(debt.reservedCents)}
                        </PastillaEstado>
                      </span>
                    )}
                    {inDispute && (
                      <span className="pt-1">
                        <PastillaEstado tono="espera">
                          En duda · {disputeReasonLabel(debt.dispute?.reason ?? null, "store")}
                        </PastillaEstado>
                      </span>
                    )}
                    {debt.dispute?.resolution === "KEPT" && (
                      <span className="text-nota text-tinta-suave">
                        Estuvo en duda: se revisó y sí es suya
                      </span>
                    )}
                  </span>
                  <span className="grid shrink-0 justify-items-end">
                    <Money cents={debt.remainingCents} />
                    {debt.paidCents > 0 && (
                      <span className="text-nota text-tinta-suave">
                        de {formatCents(debt.amountCents)}
                      </span>
                    )}
                  </span>
                </>
              );
              return (
                <li
                  key={debt.id}
                  className="grid animate-rise"
                  style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
                >
                  {canCharge ? (
                    <label className={cx(CLASE_FILA, "cursor-pointer flex-wrap pl-3", FOCO_DENTRO)}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(debt.id)}
                        className={CONTROL_ESCONDIDO}
                      />
                      <MarcaCasilla checked={checked} />
                      {detail}
                    </label>
                  ) : (
                    // En duda o toda en un cobro en curso: no puede entrar en otro cobro.
                    <div className={cx(CLASE_FILA, "flex-wrap pl-3")}>{detail}</div>
                  )}
                  {inDispute ? (
                    <button
                      type="button"
                      onClick={() => setResolvingId(debt.id)}
                      aria-label={`Resolver la duda de la nota ${debt.concept}`}
                      className={`${CLASE_ENLACE} justify-self-start pl-3`}
                    >
                      Resolver la duda
                    </button>
                  ) : (
                    debt.reservedCents === 0 && (
                      <span className="flex flex-wrap gap-x-5 pl-3">
                        {isOwner && (
                          <button
                            type="button"
                            onClick={() =>
                              debt.paidCents > 0 ? setForgiving(debt) : setCancelling(debt)
                            }
                            aria-label={
                              debt.paidCents > 0
                                ? `Perdonar el resto de la nota ${debt.concept}`
                                : `Cancelar nota ${debt.concept}`
                            }
                            className={CLASE_ENLACE}
                          >
                            {debt.paidCents > 0 ? "Perdonar el resto" : "Cancelar nota"}
                          </button>
                        )}
                        {/* No es un cobro: vive en la nota, nunca en la pantalla de cobro. */}
                        <button
                          type="button"
                          onClick={() => setSettlingOutside(debt)}
                          aria-label={`Se pagó por fuera la nota ${debt.concept}`}
                          className={CLASE_ENLACE}
                        >
                          Se pagó por fuera
                        </button>
                      </span>
                    )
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
                  <PastillaEstado tono={debt.status === "PAID" ? "corriente" : "neutral"}>
                    {closedDebtLabel({ ...debt, paidText: formatCents(debt.paidCents) })}
                  </PastillaEstado>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pt-5" aria-labelledby="su-cuenta">
        <h3 id="su-cuenta" className="pb-2 text-etiqueta text-tinta-suave">
          Su cuenta en su celular
        </h3>
        <BotonSecundario
          onClick={() => setSharing(true)}
          icon={<Smartphone className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          Compartir su cuenta
        </BotonSecundario>
      </section>

      <section className="grid gap-2 pt-5" aria-labelledby="dia-de-pago">
        <h3 id="dia-de-pago" className="text-etiqueta text-tinta-suave">
          Día de pago
        </h3>
        {customer.payday ? (
          <PaydaySummary payday={customer.payday} />
        ) : (
          <p className="text-tinta-suave">
            Sin día de pago. Fíjalo para verlo en «Hoy cobran» cuando le toque.
          </p>
        )}
        <BotonSecundario
          onClick={() => setSettingPayday(true)}
          icon={<CalendarDays className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          {customer.payday ? "Cambiar su día de pago" : "Fijar su día de pago"}
        </BotonSecundario>
      </section>

      {limitsOn && (credit || isOwner) && (
        <section className="grid gap-2 pt-5" aria-labelledby="limite-de-credito">
          <h3 id="limite-de-credito" className="text-etiqueta text-tinta-suave">
            Límite de crédito
          </h3>
          {credit ? (
            <p>
              Se le fía hasta <strong>{formatCents(credit.limitCents)}</strong>. Le quedan{" "}
              <strong>{formatCents(credit.availableCents)}</strong>.
            </p>
          ) : (
            <p className="text-tinta-suave">Sin límite. Fíjalo para que nadie le fíe de más.</p>
          )}
          {isOwner && (
            <BotonSecundario
              onClick={() => setSettingLimit(true)}
              icon={<Gauge className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              {credit ? "Cambiar su límite" : "Fijar su límite"}
            </BotonSecundario>
          )}
        </section>
      )}

      <CustomerReceipts customerId={id} />

      {available > 0 && (
        <>
          {/* Acostado, los dos botones van en un renglón para no tapar las notas. */}
          <div className="h-44 apaisado:h-24" aria-hidden />
          <div className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t-(length:--borde-ancho) border-borde bg-fondo pt-3 apaisado:pt-2 lateral:left-(--ancho-lateral)">
            <div className="ancho-contenido grid gap-2 px-5 apaisado:grid-cols-2 apaisado:items-start apaisado:pb-2">
              <BotonPrincipal disabled={selected.length === 0} onClick={() => setCharging(true)}>
                {selected.length === 0
                  ? "Elige qué cobrar"
                  : selectedCents === available
                    ? `Cobrar todo: ${formatCents(selectedCents)}`
                    : `Cobrar solo ${formatCents(selectedCents)}`}
              </BotonPrincipal>
              <BotonSecundario className="apaisado:min-h-boton" onClick={() => setAskingPart(true)}>
                Solo una parte
              </BotonSecundario>
            </div>
          </div>
        </>
      )}

      <ShareAccountSheet open={sharing} customer={customer} onClose={() => setSharing(false)} />
      <PaydaySheet
        open={settingPayday}
        payday={customer.payday}
        who="store"
        firstName={firstName}
        phoneHint={customer.phoneMasked}
        onSave={savePayday}
        onClose={() => setSettingPayday(false)}
      />
      {isOwner && (
        <CreditLimitSheet
          open={settingLimit}
          customer={customer}
          onClose={() => setSettingLimit(false)}
          onSaved={(saved) => {
            setSettingLimit(false);
            toast(
              saved.creditLimitCents == null
                ? "Límite quitado"
                : `Límite: ${formatCents(saved.creditLimitCents)}`,
            );
            void account.reload();
          }}
        />
      )}
      <NewDebtSheet
        open={noting}
        customer={customer}
        onClose={() => {
          setNoting(false);
          // Pudo cambiarle el límite desde la hoja sin anotar nada.
          void account.reload();
        }}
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
      <PartialAmountSheet
        open={askingPart}
        customer={customer}
        onClose={() => setAskingPart(false)}
        onAmount={(cents) => {
          setAskingPart(false);
          setPartCents(cents);
        }}
      />
      <ChargeSheet
        open={partCents !== null}
        customer={customer}
        amountCents={partCents ?? 0}
        onClose={() => {
          setPartCents(null);
          void account.reload();
        }}
        onCreated={(charge) => router.push(`/cobro/?id=${encodeURIComponent(charge.id)}`)}
      />
      <ForgiveDebtSheet
        debt={forgiving}
        onClose={() => setForgiving(null)}
        onForgiven={() => {
          setForgiving(null);
          toast("Se perdonó el resto de la nota");
          void account.reload();
        }}
      />
      <SettleOutsideSheet
        debt={settlingOutside}
        onClose={() => setSettlingOutside(null)}
        onSettled={() => {
          setSettlingOutside(null);
          toast("Nota cerrada: se pagó por fuera");
          void account.reload();
        }}
      />
      <ResolveDisputeSheet
        debt={resolving}
        firstName={firstName}
        onClose={() => setResolvingId(null)}
        onResolved={(resolution) => {
          setResolvingId(null);
          toast(
            resolution === "KEPT"
              ? "La nota se mantiene y ya se puede cobrar"
              : resolution === "CANCELLED"
                ? "Nota cancelada"
                : resolution === "FORGIVEN"
                  ? "Se perdonó lo que faltaba"
                  : "Nota cerrada: se pagó por fuera",
          );
          void account.reload();
        }}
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

function ForgiveDebtSheet({
  debt,
  onClose,
  onForgiven,
}: {
  debt: Debt | null;
  onClose: () => void;
  onForgiven: () => void;
}) {
  const { api } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const forgive = async () => {
    if (!debt || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/debts/${encodeURIComponent(debt.id)}/forgive`, { method: "POST", body: {} });
      onForgiven();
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
      title="¿Perdonar el resto?"
      description="La nota se cierra y lo que falta deja de contar en lo que debe. No cuenta como cobrado y no se puede deshacer."
    >
      {debt && (
        <div className="grid gap-3">
          <dl className="grid gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3">
            <div className="flex flex-wrap items-center gap-3">
              <dt className="min-w-32 flex-1 text-nombre break-words">{debt.concept}</dt>
              <dd>
                <Money cents={debt.amountCents} />
              </dd>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-tinta-suave">
              <dt className="min-w-32 flex-1">Ya pagó</dt>
              <dd>
                <Money cents={debt.paidCents} />
              </dd>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <dt className="min-w-32 flex-1">Se perdona</dt>
              <dd>
                <Money acento cents={debt.remainingCents} />
              </dd>
            </div>
          </dl>
          <ErrorNote error={error} />
          <BotonPrincipal busy={busy} onClick={() => void forgive()}>
            Perdonar {formatCents(debt.remainingCents)}
          </BotonPrincipal>
          <BotonSecundario onClick={onClose}>Conservar la nota</BotonSecundario>
        </div>
      )}
    </Sheet>
  );
}
