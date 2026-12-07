"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BUTTON_BASE, BUTTON_VARIANTS, Button } from "@/components/ui/Button";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Palomita } from "@/components/ui/Palomita";
import { Status } from "@/components/ui/Status";
import { useToast } from "@/components/ui/Toasts";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { countdown } from "@/lib/time";
import type { Charge, Customer } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { QrCode } from "./QrCode";

const POLL_MS = 2500;

/** El cobro en curso: QR, solicitud o link, y el momento en que se paga. */
export function ChargeScreen() {
  const id = useSearchParams().get("id");
  const [customerId, setCustomerId] = useState<string | null>(null);
  const back = customerId ? `/cliente/?id=${encodeURIComponent(customerId)}` : "/";
  return (
    <AppShell back={back} title="Cobro">
      {id ? (
        <ChargeView id={id} back={back} onCustomer={setCustomerId} />
      ) : (
        <LoadError error={new Error("Falta el cobro.")} onRetry={() => history.back()} />
      )}
    </AppShell>
  );
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ChargeView({
  id,
  back,
  onCustomer,
}: {
  id: string;
  back: string;
  onCustomer: (customerId: string) => void;
}) {
  const { api } = useSession();
  const { revision, lastPaidChargeId } = useMostrador();
  const path = `/api/charges/${encodeURIComponent(id)}`;
  const charge = useResource(
    `charge:${id}`,
    () => api<{ charge: Charge }>(path).then((body) => body.charge),
    revision,
  );
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<unknown>(null);
  const [checkedWithoutPayment, setCheckedWithoutPayment] = useState(false);

  const data = charge.data;
  const pending = data?.status === "PENDING";
  const customerId = data?.customerId;
  const customer = useResource(customerId ? `charge-customer:${customerId}` : null, () =>
    api<{ customer: Customer }>(`/api/customers/${encodeURIComponent(customerId ?? "")}/debts`).then(
      (body) => body.customer,
    ),
  );

  useEffect(() => {
    if (customerId) onCustomer(customerId);
  }, [customerId, onCustomer]);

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

  if (paid) return <Paid charge={data} name={name} back={back} />;
  if (!pending) return <Closed charge={data} back={back} />;

  return (
    <div className="grid animate-rise gap-4">
      <header className="grid">
        <p className="text-etiqueta text-tinta-suave">{name ? `Cobro a ${name}` : "Cobro"}</p>
        <Money size="xl" cents={data.amountCents} />
      </header>

      {data.channel === "QR" && data.qrString && (
        <section className="mx-auto w-full max-w-xs rounded-radio border border-renglon bg-superficie p-4">
          <QrCode value={data.qrString} label="Código QR para pagar con CoDi" />
          <p className="pt-2 text-center text-nota text-tinta-suave">
            Pide al cliente escanearlo con la app de su banco
          </p>
        </section>
      )}

      {data.channel === "PUSH" && (
        <section className="grid gap-2 rounded-radio border border-renglon bg-superficie p-4">
          <Status tone="pendiente">Cobro enviado</Status>
          <p>
            Le llegó al celular {customer.data?.phoneMasked ?? "del cliente"}. Debe autorizarlo en
            la app de su banco.
          </p>
        </section>
      )}

      {data.channel === "LINK" && data.linkUrl && <LinkCard url={data.linkUrl} name={name} />}

      <p className="text-etiqueta text-tinta" role="timer" aria-live="off">
        {remaining > 0
          ? data.channel === "LINK" && remaining > 3600
            ? `Vigente ${Math.floor(remaining / 3600)} h más`
            : `Vence en ${countdown(remaining)}`
          : "Venciendo…"}
      </p>

      <p className="animate-pulse text-nota text-tinta-suave" role="status">
        Esperando el pago. Esta pantalla se actualiza sola.
      </p>

      <div className="grid gap-2">
        {checkedWithoutPayment && (
          <p className="animate-fade text-etiqueta text-tinta">El banco todavía no reporta el pago.</p>
        )}
        <ErrorNote error={verifyError} />
        <Button
          variant={data.channel === "LINK" ? "secondary" : "primary"}
          block
          busy={verifying}
          onClick={() => void verify()}
        >
          Verificar pago
        </Button>
      </div>
    </div>
  );
}

function LinkCard({ url, name }: { url: string; name?: string }) {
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

  return (
    <section className="grid gap-4 rounded-radio border border-renglon bg-superficie p-4">
      <p className="text-etiqueta">Link de pago</p>
      <p className="text-nota break-all text-tinta-suave select-all">{url}</p>
      <div className="grid gap-2">
        {canShare && (
          <Button block onClick={() => void share()}>
            Compartir link
          </Button>
        )}
        <Button variant={canShare ? "secondary" : "primary"} block onClick={() => void copy()}>
          Copiar link
        </Button>
      </div>
    </section>
  );
}

function Paid({ charge, name, back }: { charge: Charge; name?: string; back: string }) {
  return (
    <div className="grid animate-rise gap-4" role="status">
      <h2 className="flex items-center gap-2 text-titular text-pagado">
        <Palomita className="size-8 shrink-0" />
        Pagado
      </h2>
      <Money size="xl" cents={charge.amountCents} />
      <p>
        {name ? `${name} ya pagó.` : "Ya se recibió el pago."}{" "}
        {charge.debtIds.length === 1
          ? "Su nota quedó saldada."
          : `Sus ${charge.debtIds.length} notas quedaron saldadas.`}
      </p>
      <Link href={back} className={cx(BUTTON_BASE, BUTTON_VARIANTS.primary, "w-full")}>
        Listo
      </Link>
    </div>
  );
}

function Closed({ charge, back }: { charge: Charge; back: string }) {
  const expired = charge.status === "EXPIRED";
  return (
    <div className="grid animate-rise gap-4">
      <h2 className="text-titular">{expired ? "El cobro venció" : "El cobro se canceló"}</h2>
      <Money size="xl" cents={charge.amountCents} />
      <p>No se recibió el pago. Las notas siguen abiertas y puedes cobrarlas otra vez.</p>
      <Link href={back} className={cx(BUTTON_BASE, BUTTON_VARIANTS.primary, "w-full")}>
        Volver a la cuenta
      </Link>
    </div>
  );
}
