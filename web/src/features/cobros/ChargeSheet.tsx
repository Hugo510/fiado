"use client";

import { Link2, QrCode as QrIcon, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BotonPrincipal, BotonSecundario, TRAZO } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { TarjetaCodigo } from "@/components/ui/TarjetaCodigo";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import { completeTourStep } from "@/lib/demo";
import { ConfirmPhone } from "./ConfirmPhone";
import { ExamplePhoneNotice, isExamplePhoneError } from "./ExamplePhoneNotice";
import { formatCents } from "@/lib/money";
import type { Channel, Charge, Customer } from "@/lib/types";

function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  /** Notas completas a cobrar. Sin ellas se cobra `amountCents` de la cuenta del cliente. */
  readonly debtIds?: readonly string[];
  readonly amountCents: number;
  readonly onClose: () => void;
  readonly onCreated: (charge: Charge) => void;
}

/** Elegir cómo cobrar. Un doble toque no crea dos cobros: viaja la misma clave. */
export function ChargeSheet({ open, customer, debtIds, amountCents, onClose, onCreated }: Props) {
  const { api, me } = useSession();
  // «Crear un link de pago» es un ajuste del dueño y nace apagado.
  const linkEnabled = me?.store.paymentLinkEnabled ?? false;
  const [busy, setBusy] = useState<Channel | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [linkUnavailable, setLinkUnavailable] = useState(false);
  // Mandar al celular pide un segundo paso: confirmar a qué número sale.
  const [confirmingPhone, setConfirmingPhone] = useState(false);
  // Cliente de ejemplo: en lugar de confirmar el número, se explica por qué no sale.
  const [examplePhone, setExamplePhone] = useState(false);
  // La clave identifica este intento de cobro: se renueva al abrir la hoja.
  const key = useRef(newIdempotencyKey());
  useEffect(() => {
    if (open) key.current = newIdempotencyKey();
  }, [open, debtIds, amountCents]);
  const close = () => {
    setConfirmingPhone(false);
    setExamplePhone(false);
    setError(null);
    onClose();
  };

  const charge = async (channel: Channel) => {
    if (busy) return;
    setBusy(channel);
    setError(null);
    try {
      const { charge: created } = await api<{ charge: Charge }>("/api/charges", {
        method: "POST",
        // Por cantidad, el servidor aparta primero de la nota más vieja.
        body: debtIds ? { debtIds, channel } : { customerId: customer.id, amountCents, channel },
        idempotencyKey: `${key.current}${channel}`.slice(0, 64),
      });
      completeTourStep("cobrar");
      setConfirmingPhone(false);
      onCreated(created);
    } catch (failure) {
      if (isExamplePhoneError(failure)) {
        // El candado del servidor: mismo aviso que si la app lo hubiera sabido antes.
        setConfirmingPhone(false);
        setExamplePhone(true);
        return;
      }
      if (failure instanceof ApiError && failure.code === "CHANNEL_UNAVAILABLE") {
        setLinkUnavailable(true);
      }
      setError(failure);
    } finally {
      setBusy(null);
    }
  };

  const first = customer.name.split(" ")[0];
  return (
    <Sheet open={open} onClose={close} title={`Cobrar a ${first}`} fill>
      {examplePhone ? (
        <ExamplePhoneNotice onAdd={close} onBack={() => setExamplePhone(false)} />
      ) : confirmingPhone ? (
        <ConfirmPhone
          customer={customer}
          amountCents={amountCents}
          busy={busy === "PUSH"}
          error={error}
          note={
            me?.store.demo ? (
              <p className="text-nota text-tinta-suave">
                En la demostración solo sale a celulares autorizados.
              </p>
            ) : undefined
          }
          onConfirm={() => void charge("PUSH")}
          onBack={() => {
            setConfirmingPhone(false);
            setError(null);
          }}
        />
      ) : (
        <div className="flex flex-1 flex-col gap-3">
          <TarjetaCodigo etiqueta={debtIds ? "Total a cobrar" : "Abono a cobrar"}>
            <Money size="grande" acento cents={amountCents} />
            <p className="pt-1 text-nota text-tinta-suave">
              {debtIds
                ? `${debtIds.length === 1 ? "1 nota" : `${debtIds.length} notas`} de ${customer.name}`
                : `Una parte de la cuenta de ${customer.name}. Baja primero su nota más vieja.`}
            </p>
          </TarjetaCodigo>

          <span className="flex-1" aria-hidden />

          <ErrorNote error={error} />
          <div className="grid gap-1">
            <BotonPrincipal
              busy={busy === "QR"}
              disabled={busy !== null}
              onClick={() => void charge("QR")}
              icon={<QrIcon className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              Cobrar {formatCents(amountCents)} con código
            </BotonPrincipal>
            <p className="pt-2 text-center text-nota text-tinta-suave">
              Lo escanea aquí, con la app de su banco.
            </p>
          </div>
          <div className="grid gap-1">
            <BotonSecundario
              disabled={busy !== null}
              onClick={() => {
                setError(null);
                if (customer.examplePhone) setExamplePhone(true);
                else setConfirmingPhone(true);
              }}
              icon={<Smartphone className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
            >
              Mandar el cobro a su celular
            </BotonSecundario>
            <p className="pt-2 text-center text-nota text-tinta-suave">
              {me?.store.demo
                ? "En la demostración solo sale a celulares autorizados. Cobra con código."
                : `Le llega a su banco, al ${customer.phoneMasked}.`}
            </p>
          </div>
          {linkEnabled && !linkUnavailable && (
            <div className="grid gap-1">
              <BotonSecundario
                busy={busy === "LINK"}
                disabled={busy !== null}
                onClick={() => void charge("LINK")}
                icon={<Link2 className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
              >
                Crear un link de pago
              </BotonSecundario>
              <p className="pt-2 text-center text-nota text-tinta-suave">
                Para mandarlo por mensaje. Vale 24 horas.
              </p>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
