"use client";

import { useState } from "react";
import { BotonSecundario, CLASE_ENLACE } from "@/components/ui/botones";
import { CompartirEnlace } from "@/components/ui/CompartirEnlace";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toasts";
import { useSession } from "@/features/sesion/SessionProvider";
import { accountUrl } from "@/lib/links";
import type { AccountLink, Customer } from "@/lib/types";
import { useResource } from "@/lib/useResource";

interface Props {
  readonly open: boolean;
  readonly customer: Customer;
  readonly onClose: () => void;
}

/**
 * «Compartir su cuenta»: el código para que el cliente lo escanee en el
 * mostrador y el enlace para mandárselo. También se anula o se desactiva aquí.
 */
export function ShareAccountSheet({ open, customer, onClose }: Props) {
  const firstName = customer.name.split(" ")[0];
  return (
    <Sheet
      open={open}
      title={`La cuenta de ${firstName} en su celular`}
      description="Que escanee el código aquí, o mándale su enlace."
      onClose={onClose}
    >
      {open && <ShareAccount customer={customer} firstName={firstName} />}
    </Sheet>
  );
}

function ShareAccount({ customer, firstName }: { customer: Customer; firstName: string }) {
  const { api, me } = useSession();
  const toast = useToast();
  const path = `/api/customers/${encodeURIComponent(customer.id)}/link`;
  const loaded = useResource(`link:${customer.id}`, () => api<{ link: AccountLink }>(path));
  const [changed, setChanged] = useState<AccountLink | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"rotate" | "state" | null>(null);
  const [error, setError] = useState<unknown>(null);

  if (loaded.loading) return <ListSkeleton rows={3} />;
  if (!loaded.data) return <LoadError error={loaded.error} onRetry={() => void loaded.reload()} />;
  const link = changed ?? loaded.data.link;

  const run = async (action: "rotate" | "state", call: () => Promise<{ link: AccountLink }>) => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      setChanged((await call()).link);
      setConfirming(false);
      return true;
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const rotate = async () => {
    const done = await run("rotate", () => api(`${path}/rotate`, { method: "POST", body: {} }));
    if (done) toast("Enlace anulado. Este es el nuevo.");
  };
  const setEnabled = async (enabled: boolean) => {
    const done = await run("state", () => api(path, { method: "PUT", body: { enabled } }));
    if (done) toast(enabled ? "Enlace activado" : "Enlace desactivado");
  };

  return (
    <div className="grid gap-4 pb-5">
      {!link.publicAccountEnabled && (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
          Mi cuenta está apagada para todo el negocio: ningún enlace abre hasta que el dueño la
          encienda en Ajustes.
        </p>
      )}
      {link.enabled ? (
        <CompartirEnlace
          principal
          url={accountUrl(window.location.origin, link.token)}
          qrLabel={`Código de la cuenta de ${firstName}`}
          message={`${firstName}, aquí puedes ver tu cuenta en la tienda:`}
          action={`Mandarle su enlace a ${firstName}`}
        />
      ) : (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
          El enlace de {firstName} está desactivado: no abre su cuenta hasta que lo actives.
        </p>
      )}
      {link.enabled && me?.store.demo && (
        // En la demostración no hay otro celular a la mano: se abre aquí mismo.
        <a
          href={accountUrl(window.location.origin, link.token)}
          target="_blank"
          rel="noreferrer"
          className={`${CLASE_ENLACE} justify-self-start`}
        >
          Abrir la cuenta de {firstName} en otra pestaña
        </a>
      )}
      <p className="text-nota text-tinta-suave">
        Quien tenga el enlace ve el saldo, las notas y los pagos de {firstName}. No ve a otros
        clientes ni su celular completo.
      </p>
      <ErrorNote error={error} />

      {confirming ? (
        <div className="grid gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3">
          <p className="text-nombre">¿Anular el enlace de {firstName}?</p>
          <p className="text-nota text-tinta-suave">
            El enlace que ya tiene dejará de servir en este momento. Tendrás que compartirle el
            nuevo.
          </p>
          <BotonSecundario busy={busy === "rotate"} onClick={() => void rotate()}>
            Sí, anular y crear otro
          </BotonSecundario>
          <button type="button" className={CLASE_ENLACE} onClick={() => setConfirming(false)}>
            No anular
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-5">
          <button type="button" className={CLASE_ENLACE} onClick={() => setConfirming(true)}>
            Anular este enlace
          </button>
          <button
            type="button"
            className={CLASE_ENLACE}
            disabled={busy === "state"}
            onClick={() => void setEnabled(!link.enabled)}
          >
            {link.enabled ? "Desactivar el enlace" : "Activar el enlace"}
          </button>
        </div>
      )}
    </div>
  );
}
