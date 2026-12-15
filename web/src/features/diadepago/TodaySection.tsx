"use client";

import { ChevronRight, MessageCircle, QrCode as QrIcon, Share2, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toasts";
import { ConfirmPhone } from "@/features/cobros/ConfirmPhone";
import { ExamplePhoneNotice, isExamplePhoneError } from "@/features/cobros/ExamplePhoneNotice";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { accountUrl } from "@/lib/links";
import { formatCents } from "@/lib/money";
import { dueDateLabel, todayStatusLabel, type TodayStatus } from "@/lib/payday";
import type { AccountLink, Charge, TodayEntry, TodayList } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { whatsappUrl } from "@/lib/whatsapp";

const TONE: Record<TodayStatus, "corriente" | "espera" | "neutral"> = {
  PAID: "corriente",
  SENT: "espera",
  SCHEDULED: "espera",
  NOT_PAID: "neutral",
  FAILED: "neutral",
  NO_AUTO: "neutral",
};

/**
 * «Hoy cobran»: a quién le toca pagar hoy y qué pasó con su cobro. Si a nadie
 * le toca, la sección no aparece.
 */
export function TodaySection() {
  const { api } = useSession();
  const { revision } = useMostrador();
  const today = useResource("paydays-today", () => api<TodayList>("/api/paydays/today"), revision);
  const [chosen, setChosen] = useState<string | null>(null);

  if (today.loading && !today.data) return null;
  if (!today.data) {
    return (
      <section aria-labelledby="hoy-cobran" className="grid gap-2">
        <h2 id="hoy-cobran" className="text-etiqueta text-tinta-suave">
          Hoy cobran
        </h2>
        <ErrorNote error={today.error} />
        <button
          type="button"
          className={`${CLASE_ENLACE} justify-self-start`}
          onClick={() => void today.reload()}
        >
          Volver a intentar
        </button>
      </section>
    );
  }
  const { date, entries } = today.data;
  if (entries.length === 0) return null;
  const entry = entries.find((each) => each.customer.id === chosen) ?? null;

  return (
    <section aria-labelledby="hoy-cobran" className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="hoy-cobran" className="text-etiqueta text-tinta">
          Hoy cobran
        </h2>
        <p className="text-nota text-tinta-suave">
          {dueDateLabel(date)} · {entries.length === 1 ? "1 cliente" : `${entries.length} clientes`}
        </p>
      </div>
      <ul className="grid gap-2">
        {entries.map((each) => (
          // Una sola tarjeta por cliente: su fila y, dentro, el cobro de un toque.
          <li
            key={each.customer.id}
            className="grid rounded-radio border-(length:--borde-ancho) border-borde bg-fondo relieve relieve-sm"
          >
            <button
              type="button"
              className="flex min-h-fila w-full flex-wrap items-center gap-3 rounded-radio py-2 pr-3 pl-2 text-left"
              onClick={() => setChosen(each.customer.id)}
            >
              <Avatar name={each.customer.name} />
              <span className="grid min-w-32 flex-1 justify-items-start gap-1">
                <span className="line-clamp-2 text-nombre break-words">{each.customer.name}</span>
                <PastillaEstado tono={TONE[each.status]}>{todayStatusLabel(each)}</PastillaEstado>
                {each.customer.disputedCount > 0 && (
                  <span className="text-nota text-tinta-suave">
                    Tiene {each.customer.disputedCount === 1 ? "una nota" : "notas"} en duda
                  </span>
                )}
              </span>
              {each.customer.balanceCents > 0 && <Money cents={each.customer.balanceCents} />}
              <ChevronRight className="size-5 shrink-0 text-tinta" strokeWidth={TRAZO} aria-hidden />
            </button>
            {/* Sin cobro automático: se le manda ahora, de un toque, sin entrar a su cuenta. */}
            {each.status === "NO_AUTO" && !each.charge && each.customer.availableCents > 0 && (
              <div className="px-2 pb-2">
                <QuickPush entry={each} onSent={() => void today.reload()} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <TodaySheet
        entry={entry}
        onClose={() => setChosen(null)}
        onChanged={() => void today.reload()}
      />
    </section>
  );
}

/** «Mandar el cobro ahora» desde la fila: mismo cobro que el de la hoja. */
function QuickPush({ entry, onSent }: { entry: TodayEntry; onSent: () => void }) {
  const { api } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const [examplePhone, setExamplePhone] = useState(false);
  const { customer } = entry;
  const first = customer.name.split(" ")[0];
  const cancel = () => {
    setConfirming(false);
    setExamplePhone(false);
    setError(null);
  };

  const push = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api<{ charge: Charge }>(
        `/api/customers/${encodeURIComponent(customer.id)}/payday/push`,
        { method: "POST", body: {} },
      );
      toast(`Cobro enviado al celular de ${first}`);
      setConfirming(false);
      onSent();
    } catch (failure) {
      if (isExamplePhoneError(failure)) setExamplePhone(true);
      else setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <BotonSecundario
        onClick={() => {
          setExamplePhone(customer.examplePhone === true);
          setConfirming(true);
        }}
        icon={<Smartphone className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
      >
        Mandarle el cobro a {first}: {formatCents(customer.availableCents)}
      </BotonSecundario>
      {/* De un toque se abre la confirmación del número; el cobro sale hasta el «sí». */}
      <Sheet open={confirming} onClose={cancel} title={`Cobrar a ${first}`} fill>
        {confirming &&
          (examplePhone ? (
            <ExamplePhoneNotice onAdd={cancel} onBack={cancel} />
          ) : (
            <ConfirmPhone
              customer={customer}
              amountCents={customer.availableCents}
              busy={busy}
              error={error}
              onConfirm={() => void push()}
              onBack={cancel}
            />
          ))}
      </Sheet>
    </>
  );
}

function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

function TodaySheet({
  entry,
  onClose,
  onChanged,
}: {
  entry: TodayEntry | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  return (
    <Sheet
      open={entry !== null}
      onClose={onClose}
      title={entry ? `Hoy cobra ${entry.customer.name.split(" ")[0]}` : "Hoy cobran"}
      description={entry ? todayStatusLabel(entry) : undefined}
    >
      {entry && (
        <TodayActions
          key={entry.customer.id}
          entry={entry}
          onClose={onClose}
          onChanged={onChanged}
        />
      )}
    </Sheet>
  );
}

function TodayActions({
  entry,
  onClose,
  onChanged,
}: {
  entry: TodayEntry;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { api, me, isOwner } = useSession();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<"push" | "qr" | "share" | "whatsapp" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reminder, setReminder] = useState<string | null>(null);
  const [confirmingPhone, setConfirmingPhone] = useState(false);
  const [examplePhone, setExamplePhone] = useState(false);
  const key = useRef(newIdempotencyKey());
  const { customer, charge } = entry;
  const first = customer.name.split(" ")[0];
  const available = customer.availableCents;
  const path = `/api/customers/${encodeURIComponent(customer.id)}`;

  const run = async (kind: "push" | "qr" | "share" | "whatsapp", action: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (failure) {
      if (isExamplePhoneError(failure)) {
        setConfirmingPhone(false);
        setExamplePhone(true);
      } else {
        setError(failure);
      }
    } finally {
      setBusy(null);
    }
  };
  const pushNow = () =>
    run("push", async () => {
      await api<{ charge: Charge }>(`${path}/payday/push`, { method: "POST", body: {} });
      toast(`Cobro enviado al celular de ${first}`);
      onChanged();
      onClose();
    });
  const chargeHere = () =>
    run("qr", async () => {
      const created = await api<{ charge: Charge }>("/api/charges", {
        method: "POST",
        body: { customerId: customer.id, amountCents: available, channel: "QR" },
        idempotencyKey: `${key.current}QR`.slice(0, 64),
      });
      router.push(`/cobro/?id=${encodeURIComponent(created.charge.id)}`);
    });
  /** El recordatorio con su monto y el enlace de su cuenta. */
  const reminderParts = async () => {
    const { link } = await api<{ link: AccountLink }>(`${path}/link`);
    if (!link.enabled || !link.publicAccountEnabled) {
      throw new Error(`La cuenta de ${first} en su celular está apagada. Enciéndela desde su cuenta.`);
    }
    return {
      url: accountUrl(window.location.origin, link.token),
      text:
        `${first}, hoy es tu día de pago en ${me?.store.name ?? "la tienda"}. ` +
        `Debes ${formatCents(customer.balanceCents)}. Aquí puedes ver tu cuenta y pagar:`,
    };
  };
  const sendWhatsApp = () => {
    // La pestaña se abre con el toque; después de esperar al enlace el navegador la bloquearía.
    const tab = window.open("about:blank", "_blank");
    return run("whatsapp", async () => {
      try {
        const { text, url } = await reminderParts();
        const target = whatsappUrl(`${text} ${url}`, isOwner ? customer.phone : null);
        if (tab) {
          tab.opener = null;
          tab.location.replace(target);
        } else {
          window.location.assign(target);
        }
      } catch (failure) {
        tab?.close();
        throw failure;
      }
    });
  };
  const share = () =>
    run("share", async () => {
      const { text, url } = await reminderParts();
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({ text, url });
        } catch {
          // La persona cerró la hoja de compartir: no es un error.
        }
        return;
      }
      try {
        await navigator.clipboard.writeText(`${text} ${url}`);
        toast("Recordatorio copiado. Pégalo en tu mensaje.");
      } catch {
        // Sin permiso para el portapapeles: se muestra para copiarlo a mano.
        setReminder(`${text} ${url}`);
      }
    });

  if (examplePhone) {
    return (
      <div className="grid gap-3 pb-5">
        <ExamplePhoneNotice onAdd={onClose} onBack={() => setExamplePhone(false)} />
      </div>
    );
  }
  if (confirmingPhone) {
    return (
      <div className="grid gap-3 pb-5">
        <ConfirmPhone
          customer={customer}
          amountCents={available}
          busy={busy === "push"}
          error={error}
          onConfirm={() => void pushNow()}
          onBack={() => {
            setConfirmingPhone(false);
            setError(null);
          }}
        />
      </div>
    );
  }

  return (
    <div className="grid gap-3 pb-5">
      <p className="flex flex-wrap items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
        <span className="min-w-32 flex-1 text-nombre break-words">{customer.name}</span>
        {customer.balanceCents > 0 ? (
          <Money acento cents={customer.balanceCents} />
        ) : (
          <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
        )}
      </p>
      <ErrorNote error={error} />

      {charge ? (
        <Link
          href={`/cobro/?id=${encodeURIComponent(charge.id)}`}
          className={`${CLASE_FILA} pl-3`}
        >
          <span className="grid min-w-0 flex-1 justify-items-start gap-1">
            <span className="text-nombre">Cobro enviado a su celular</span>
            <PastillaEstado tono="espera">Esperando que lo acepte</PastillaEstado>
          </span>
          <Money cents={charge.amountCents} />
          <ChevronRight className="size-5 shrink-0 text-tinta" strokeWidth={TRAZO} aria-hidden />
        </Link>
      ) : (
        available > 0 && (
          <>
            <BotonPrincipal
              disabled={busy !== null}
              onClick={() => {
                setError(null);
                if (customer.examplePhone) setExamplePhone(true);
                else setConfirmingPhone(true);
              }}
              icon={<Smartphone className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              Mandar el cobro de {formatCents(available)} ahora
            </BotonPrincipal>
            <p className="text-center text-nota text-tinta-suave">
              Le llega a su banco, al {customer.phoneMasked}.
            </p>
            <BotonSecundario
              busy={busy === "qr"}
              disabled={busy !== null}
              onClick={() => void chargeHere()}
              icon={<QrIcon className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              Cobrar aquí con código
            </BotonSecundario>
          </>
        )
      )}
      {customer.balanceCents > 0 && (
        <BotonSecundario
          busy={busy === "share"}
          disabled={busy !== null}
          onClick={() => void share()}
          icon={<Share2 className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          Compartir recordatorio
        </BotonSecundario>
      )}
      {customer.balanceCents > 0 && (
        <BotonSecundario
          busy={busy === "whatsapp"}
          disabled={busy !== null}
          onClick={() => void sendWhatsApp()}
          icon={<MessageCircle className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          Mandar por WhatsApp
        </BotonSecundario>
      )}
      {reminder && (
        <label className="grid gap-2">
          <span className="text-etiqueta">Copia este recordatorio</span>
          <textarea
            readOnly
            rows={4}
            value={reminder}
            onFocus={(event) => event.target.select()}
            className="w-full rounded-radio border-(length:--borde-ancho) border-borde-fuerte bg-fondo p-3 text-nota break-all"
          />
        </label>
      )}
      <Link
        href={`/cliente/?id=${encodeURIComponent(customer.id)}`}
        className={`${CLASE_ENLACE} justify-self-start`}
      >
        Ver la cuenta de {first}
      </Link>
    </div>
  );
}
