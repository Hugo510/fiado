"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { AvisoEspera } from "@/components/ui/AvisoEspera";
import {
  BotonPrincipal,
  BotonSecundario,
  CLASE_ENLACE,
  CLASE_PRINCIPAL,
  CLASE_SECUNDARIO,
} from "@/components/ui/botones";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Palomita } from "@/components/ui/Palomita";
import { TarjetaCodigo } from "@/components/ui/TarjetaCodigo";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { completeTourStep } from "@/lib/demo";
import { formatCents } from "@/lib/money";
import { countdown, serverNow, syncClock } from "@/lib/time";
import type { Charge, Customer } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { QrCode } from "./QrCode";

const POLL_MS = 2500;
/**
 * El cobro llena la pantalla del teléfono; en tableta y escritorio queda como
 * un ticket centrado, con su botón pegado al contenido.
 */
const CLASE_TICKET =
  "flex flex-1 animate-rise flex-col amplio:mx-auto amplio:w-full amplio:max-w-md amplio:flex-none";

/** El cobro en curso: QR, solicitud o link, y el momento en que se paga. */
export function ChargeScreen() {
  const id = useSearchParams().get("id");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const back = customer ? `/cliente/?id=${encodeURIComponent(customer.id)}` : "/";
  return (
    <AppShell
      back={back}
      backLabel={customer ? "Volver a la cuenta" : "Volver a la libreta"}
      title={customer ? `Cobrar a ${customer.name.split(" ")[0]}` : "Cobro"}
    >
      {id ? (
        <ChargeView id={id} back={back} onCustomer={setCustomer} />
      ) : (
        <LoadError error={new Error("Falta el cobro.")} onRetry={() => history.back()} />
      )}
    </AppShell>
  );
}

/**
 * La hora del servidor, releída cada segundo. Se lee al pintar y no se guarda:
 * así el primer contador ya sale con el reloj recién sincronizado.
 */
function useNow(active: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return serverNow();
}

function ChargeView({
  id,
  back,
  onCustomer,
}: {
  id: string;
  back: string;
  onCustomer: (customer: Customer) => void;
}) {
  const { api, me } = useSession();
  const { revision, lastPaidChargeId } = useMostrador();
  const path = `/api/charges/${encodeURIComponent(id)}`;
  const charge = useResource(
    `charge:${id}`,
    () => api<{ charge: Charge; serverTime?: number }>(path).then((body) => {
      syncClock(body.serverTime);
      return body.charge;
    }),
    revision,
  );
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<unknown>(null);
  const [checkedWithoutPayment, setCheckedWithoutPayment] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const demo = me?.store.demo === true;

  const data = charge.data;
  const pending = data?.status === "PENDING";
  const customerId = data?.customerId;
  const customer = useResource(customerId ? `charge-customer:${customerId}` : null, () =>
    api<{ customer: Customer }>(
      `/api/customers/${encodeURIComponent(customerId ?? "")}/debts`,
    ).then((body) => body.customer),
  );

  const loadedCustomer = customer.data;
  useEffect(() => {
    if (loadedCustomer) onCustomer(loadedCustomer);
  }, [loadedCustomer, onCustomer]);

  // Mientras está pendiente se consulta cada 2.5 s; el aviso de mostrador lo adelanta.
  const reload = charge.reload;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pending, reload]);

  const now = useNow(pending);

  if (charge.loading) return <ListSkeleton rows={3} />;
  if (!data) return <LoadError error={charge.error} onRetry={() => void charge.reload()} />;

  const paid = data.status === "PAID" || lastPaidChargeId === data.id;
  const remaining = data.validUntil - now;
  const name = customer.data?.name;

  const verify = async () => {
    setVerifying(true);
    setVerifyError(null);
    setCheckedWithoutPayment(false);
    try {
      const { charge: fresh } = await api<{ charge: Charge }>(`${path}/verify`, {
        method: "POST",
        body: {},
      });
      setCheckedWithoutPayment(fresh.status === "PENDING");
      await charge.reload();
    } catch (failure) {
      setVerifyError(failure);
    } finally {
      setVerifying(false);
    }
  };

  // Cancelar suelta lo apartado: esas notas pueden entrar en otro cobro.
  const cancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setVerifyError(null);
    try {
      await api(`${path}/cancel`, { method: "POST", body: {} });
      await charge.reload();
    } catch (failure) {
      setVerifyError(failure);
    } finally {
      setCancelling(false);
    }
  };

  // Solo en la tienda de demostración: el pago entra como uno real, sin mover dinero.
  const simulate = async () => {
    if (simulating) return;
    setSimulating(true);
    setVerifyError(null);
    try {
      await api(`${path}/simulate-payment`, { method: "POST", body: {} });
      completeTourStep("pagar");
      await charge.reload();
    } catch (failure) {
      setVerifyError(failure);
    } finally {
      setSimulating(false);
    }
  };

  if (paid) return <Paid charge={data} name={name} back={back} />;
  if (!pending) return <Closed charge={data} back={back} />;

  const left =
    remaining > 0
      ? data.channel === "LINK" && remaining > 3600
        ? `${Math.floor(remaining / 3600)} h`
        : countdown(remaining)
      : null;
  const store = me?.store.name;
  const codigo = data.channel === "QR" && Boolean(data.qrString);

  return (
    <div
      className={`${CLASE_TICKET} gap-5 apaisado:grid apaisado:grid-cols-2 apaisado:items-center`}
    >
      <TarjetaCodigo etiqueta={data.kind === "PARTIAL" ? "Abono a pagar" : "Total a pagar"}>
        {/* Acostado, con código: el monto va a un lado para dejarle todo el alto al código. */}
        <Money
          size="grande"
          acento
          cents={data.amountCents}
          className={codigo ? "apaisado:hidden" : undefined}
        />

        {data.channel === "QR" && data.qrString && (
          <>
            <div className="mt-3 w-full max-w-57 rounded-radio border-(length:--borde-ancho) border-borde bg-fondo p-2 apaisado:mt-0 apaisado:max-w-[max(10rem,calc(100dvh-12rem))]">
              <QrCode value={data.qrString} label="Código QR para pagar con CoDi" />
            </div>
            <p className="pt-3 text-center text-nombre font-black">
              Escanéalo con la app de tu banco
            </p>
            <p className="text-center text-nota text-tinta-suave apaisado:hidden">
              Cobro CoDi{store ? ` a ${store}` : ""}
            </p>
          </>
        )}

        {data.channel === "PUSH" && (
          <>
            <p className="pt-3 text-center text-nombre font-black">
              El cobro ya está en su celular
            </p>
            <p className="text-center text-nota text-tinta-suave">
              Le llegó al {customer.data?.phoneMasked ?? "celular del cliente"}. Lo autoriza en la
              app de su banco.
            </p>
          </>
        )}

        {data.channel === "LINK" && data.linkUrl && (
          <>
            <p className="pt-3 text-center text-nombre font-black">Link de pago</p>
            <p className="max-w-full text-center text-nota break-all text-tinta-suave select-all">
              {data.linkUrl}
            </p>
          </>
        )}
      </TarjetaCodigo>

      <div className="flex flex-1 flex-col gap-5 apaisado:gap-3">
        {codigo && (
          <p className="hidden text-center apaisado:block">
            <Money size="grande" acento ajustar cents={data.amountCents} />
            <span className="block text-nota text-tinta-suave">
              Cobro CoDi{store ? ` a ${store}` : ""}
            </span>
          </p>
        )}
        <AvisoEspera contador={left ?? "Venciendo…"} etiqueta={left ? "Vence en" : undefined}>
          Esperando el pago
        </AvisoEspera>

        <span className="flex-1 apaisado:hidden" aria-hidden />

        <div className="grid gap-3">
          {checkedWithoutPayment && (
            <p className="animate-fade rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
              El banco todavía no reporta el pago. Espera unos segundos y vuelve a verificar.
            </p>
          )}
          <ErrorNote error={verifyError} />
          {data.channel === "LINK" && data.linkUrl ? (
            <>
              <LinkActions url={data.linkUrl} name={name} amountCents={data.amountCents} />
              <BotonSecundario busy={verifying} onClick={() => void verify()}>
                Verificar el pago de {formatCents(data.amountCents)}
              </BotonSecundario>
            </>
          ) : (
            <BotonPrincipal busy={verifying} onClick={() => void verify()}>
              Verificar el pago de {formatCents(data.amountCents)}
            </BotonPrincipal>
          )}
          {demo && (
            <div className="grid gap-1">
              <BotonSecundario
                busy={simulating}
                disabled={verifying || cancelling}
                onClick={() => void simulate()}
              >
                Simular que el cliente pagó
              </BotonSecundario>
              <p className="text-center text-nota text-tinta-suave">
                Solo en la demostración. No se mueve dinero.
              </p>
            </div>
          )}
          <button
            type="button"
            disabled={cancelling || verifying || simulating}
            aria-busy={cancelling || undefined}
            onClick={() => void cancel()}
            className={`${CLASE_ENLACE} justify-self-center`}
          >
            {cancelling ? "Cancelando…" : "Cancelar este cobro"}
          </button>
        </div>
      </div>
    </div>
  );
}

function LinkActions({
  url,
  name,
  amountCents,
}: {
  url: string;
  name?: string;
  amountCents: number;
}) {
  const toast = useToast();
  const canShare = typeof navigator !== "undefined" && "share" in navigator;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copiado");
    } catch {
      toast("No se pudo copiar. Mantén presionado el link.", "error");
    }
  };
  const share = async () => {
    try {
      await navigator.share({
        title: "Pago de tu cuenta",
        text: name ? `Hola ${name.split(" ")[0]}, aquí puedes pagar tu cuenta:` : undefined,
        url,
      });
    } catch {
      // La persona cerró el menú de compartir.
    }
  };

  // Una sola acción principal: compartir si el teléfono puede; si no, copiar.
  return canShare ? (
    <>
      <BotonPrincipal onClick={() => void share()}>
        Compartir el link de {formatCents(amountCents)}
      </BotonPrincipal>
      <BotonSecundario onClick={() => void copy()}>Copiar link</BotonSecundario>
    </>
  ) : (
    <BotonPrincipal onClick={() => void copy()}>
      Copiar el link de {formatCents(amountCents)}
    </BotonPrincipal>
  );
}

function Paid({ charge, name, back }: { charge: Charge; name?: string; back: string }) {
  return (
    <div className={`${CLASE_TICKET} gap-3`} role="status">
      <div className="grid justify-items-center gap-2 rounded-radio-lg bg-verde-tenue px-5 py-5 text-center">
        <h2 className="flex items-center gap-2 text-titular text-verde">
          <Palomita className="size-8 shrink-0" />
          Pagado
        </h2>
        <Money size="grande" cents={charge.amountCents} />
        <p>
          {name ? `${name} ya pagó.` : "Ya se recibió el pago."}{" "}
          {charge.kind === "PARTIAL"
            ? "Su abono ya bajó de su cuenta."
            : charge.debtIds.length === 1
              ? "Su nota quedó saldada."
              : `Sus ${charge.debtIds.length} notas quedaron saldadas.`}
        </p>
      </div>
      {charge.receiptId && (
        <Link
          href={`/comprobante/?id=${encodeURIComponent(charge.receiptId)}`}
          className={CLASE_SECUNDARIO}
        >
          Ver el comprobante
        </Link>
      )}
      <span className="flex-1" aria-hidden />
      <Link href={back} className={CLASE_PRINCIPAL}>
        Listo, volver a la cuenta
      </Link>
    </div>
  );
}

function Closed({ charge, back }: { charge: Charge; back: string }) {
  const expired = charge.status === "EXPIRED";
  return (
    <div className={`${CLASE_TICKET} gap-3`}>
      <div className="grid gap-2 rounded-radio-lg border-(length:--borde-ancho) border-borde px-5 py-5">
        <h2 className="text-titular">{expired ? "El cobro venció" : "El cobro se canceló"}</h2>
        <Money size="grande" acento cents={charge.amountCents} />
        <p>No se recibió el pago. Las notas siguen abiertas y puedes cobrarlas otra vez.</p>
        <p className="text-nota text-tinta-suave">
          Si el cliente paga con ese código de todos modos, el pago se aplica a sus notas más
          viejas y queda su comprobante. Si es más de lo que debe, aparece en «Por revisar».
        </p>
      </div>
      <span className="flex-1" aria-hidden />
      <Link href={back} className={CLASE_PRINCIPAL}>
        Volver a la cuenta
      </Link>
    </div>
  );
}
