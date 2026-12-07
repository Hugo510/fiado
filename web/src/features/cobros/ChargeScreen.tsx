"use client";

import {
  Check,
  Clock3,
  Copy,
  Hourglass,
  RefreshCw,
  Share2,
  Smartphone,
  TimerOff,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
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
    <div className="grid animate-rise gap-5 pt-1">
      <header className="text-center">
        <p className="text-sm font-semibold text-muted">{name ? `Cobro a ${name}` : "Cobro"}</p>
        <Money split cents={data.amountCents} className="text-[3.2rem] leading-none font-semibold" />
      </header>

      {data.channel === "QR" && data.qrString && (
        <section className="mx-auto w-full max-w-xs rounded-[32px] border border-line bg-surface p-4 shadow-card">
          <QrCode value={data.qrString} label="Código QR para pagar con CoDi" />
          <p className="mt-3 text-center text-sm font-medium text-muted">
            Pide al cliente escanearlo con la app de su banco
          </p>
        </section>
      )}

      {data.channel === "PUSH" && (
        <section className="grid justify-items-center gap-4 rounded-[32px] border border-line bg-surface px-6 py-8 text-center shadow-card">
          <span className="relative grid size-24 place-items-center">
            <span className="absolute inset-0 animate-ring rounded-full bg-brand/30" />
            <span
              className="absolute inset-0 animate-ring rounded-full bg-brand/30"
              style={{ animationDelay: "0.6s" }}
            />
            <span className="relative grid size-20 place-items-center rounded-full bg-brand text-on-brand">
              <Smartphone className="size-9" aria-hidden />
            </span>
          </span>
          <div>
            <p className="text-lg font-semibold">Solicitud enviada</p>
            <p className="text-sm text-muted">
              Le llegó al celular {customer.data?.phoneMasked ?? "del cliente"}. Debe autorizarla
              en la app de su banco.
            </p>
          </div>
        </section>
      )}

      {data.channel === "LINK" && data.linkUrl && <LinkCard url={data.linkUrl} name={name} />}

      <p
        className={cx(
          "mx-auto flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold",
          remaining <= 60 ? "bg-danger-soft text-danger" : "bg-surface-2 text-muted",
        )}
        role="timer"
        aria-live="off"
      >
        <Clock3 className="size-4" aria-hidden />
        {remaining > 0
          ? data.channel === "LINK" && remaining > 3600
            ? `Vigente ${Math.floor(remaining / 3600)} h más`
            : `Vence en ${countdown(remaining)}`
          : "Venciendo…"}
      </p>

      <p className="flex items-center justify-center gap-2 text-sm text-muted" role="status">
        <Hourglass className="size-4 animate-pulse" aria-hidden />
        Esperando el pago. Esta pantalla se actualiza sola.
      </p>

      <div className="grid gap-2">
        {checkedWithoutPayment && (
          <p className="animate-fade rounded-2xl bg-surface-2 px-4 py-3 text-center text-sm text-muted">
            El banco todavía no reporta el pago.
          </p>
        )}
        <ErrorNote error={verifyError} />
        <Button
          variant="secondary"
          block
          busy={verifying}
          onClick={() => void verify()}
          icon={<RefreshCw className="size-5" aria-hidden />}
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
    <section className="grid gap-3 rounded-[32px] border border-line bg-surface p-5 shadow-card">
      <p className="font-semibold">Link de pago</p>
      <p className="rounded-2xl bg-surface-2 px-4 py-3 text-sm break-all text-muted select-all">
        {url}
      </p>
      <div className={cx("grid gap-2", canShare && "grid-cols-2")}>
        {canShare && (
          <Button onClick={() => void share()} icon={<Share2 className="size-5" aria-hidden />}>
            Compartir
          </Button>
        )}
        <Button
          variant="secondary"
          onClick={() => void copy()}
          icon={<Copy className="size-5" aria-hidden />}
        >
          Copiar
        </Button>
      </div>
    </section>
  );
}

function Paid({ charge, name, back }: { charge: Charge; name?: string; back: string }) {
  return (
    <div className="grid justify-items-center gap-6 pt-10 text-center" role="status">
      <span className="relative grid size-32 place-items-center">
        <span className="absolute inset-0 animate-ring rounded-full bg-ok/30" />
        <span className="relative grid size-28 animate-pop place-items-center rounded-full bg-ok text-white shadow-float">
          <svg viewBox="0 0 48 48" className="size-16" fill="none" aria-hidden>
            <path
              d="M12 25l8.5 8.5L36 16"
              stroke="currentColor"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="48"
              className="animate-draw"
            />
          </svg>
        </span>
      </span>
      <div className="animate-rise" style={{ animationDelay: "250ms" }}>
        <h2 className="font-display text-4xl font-semibold tracking-tight">¡Pagado!</h2>
        <p className="mt-1 text-muted">
          {name ? `${name} pagó` : "Se recibieron"}{" "}
          <Money cents={charge.amountCents} className="font-semibold text-ink" />
        </p>
        <p className="mt-1 text-sm text-muted">
          {charge.debtIds.length === 1
            ? "Su nota quedó saldada."
            : `Sus ${charge.debtIds.length} notas quedaron saldadas.`}
        </p>
      </div>
      <Link
        href={back}
        className="mt-2 inline-flex min-h-14 w-full max-w-xs animate-rise items-center justify-center gap-2 rounded-2xl bg-brand px-6 text-[1.05rem] font-semibold text-on-brand shadow-card active:scale-[0.97]"
        style={{ animationDelay: "400ms" }}
      >
        <Check className="size-5" aria-hidden />
        Listo
      </Link>
    </div>
  );
}

function Closed({ charge, back }: { charge: Charge; back: string }) {
  const expired = charge.status === "EXPIRED";
  return (
    <div className="grid animate-rise justify-items-center gap-4 pt-10 text-center">
      <span className="grid size-24 place-items-center rounded-full bg-surface-2 text-muted">
        <TimerOff className="size-10" aria-hidden />
      </span>
      <div>
        <h2 className="font-display text-3xl font-semibold tracking-tight">
          {expired ? "El cobro venció" : "El cobro se canceló"}
        </h2>
        <p className="mx-auto mt-1 max-w-xs text-muted">
          No se recibió el pago de <Money cents={charge.amountCents} className="font-semibold" />.
          Las notas siguen abiertas y puedes cobrarlas otra vez.
        </p>
      </div>
      <Link
        href={back}
        className="inline-flex min-h-14 w-full max-w-xs items-center justify-center rounded-2xl bg-brand px-6 text-[1.05rem] font-semibold text-on-brand shadow-card active:scale-[0.97]"
      >
        Volver a la cuenta
      </Link>
    </div>
  );
}
