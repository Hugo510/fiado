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
 * mostrador y el enlace para mandárselo. Aquí también se cambia por uno nuevo o se apaga.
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
  const { api, me, isOwner } = useSession();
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
    if (done) toast("Enlace cambiado. Este es el nuevo.");
  };
  const setEnabled = async (enabled: boolean) => {
    const done = await run("state", () => api(path, { method: "PUT", body: { enabled } }));
    if (done) toast(enabled ? "Su cuenta en el celular quedó encendida" : "Su cuenta en el celular quedó apagada");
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
          message={`${firstName}, aquí puedes ver tu cuenta en ${me?.store.name ?? "la tienda"}:`}
          whatsappPhone={isOwner ? customer.phone : null}
          action={`Mandarle su enlace a ${firstName}`}
        />
      ) : (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
          La cuenta de {firstName} en su celular está apagada: su enlace no abre hasta que la enciendas.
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
          <p className="text-nombre">¿Cambiar el enlace de {firstName}?</p>
          <p className="text-nota text-tinta-suave">
            El enlace que ya tiene dejará de servir en este momento. Tendrás que compartirle el
            nuevo.
          </p>
          <BotonSecundario busy={busy === "rotate"} onClick={() => void rotate()}>
            Sí, cambiarlo por uno nuevo
          </BotonSecundario>
          <button type="button" className={CLASE_ENLACE} onClick={() => setConfirming(false)}>
            No cambiarlo
          </button>
        </div>
      ) : (
        <div className="grid gap-3">
          <div className="grid justify-items-start">
            <button type="button" className={CLASE_ENLACE} onClick={() => setConfirming(true)}>
              Cambiar por un enlace nuevo
            </button>
            <p className="text-nota text-tinta-suave">
              Si lo compartió o lo perdió: el que ya tiene deja de servir.
            </p>
          </div>
          <div className="grid justify-items-start">
            <button
              type="button"
              className={CLASE_ENLACE}
              disabled={busy === "state"}
              onClick={() => void setEnabled(!link.enabled)}
            >
              {link.enabled ? "Apagar su cuenta en el celular" : "Encender su cuenta en el celular"}
            </button>
            <p className="text-nota text-tinta-suave">
              {link.enabled
                ? "Su enlace deja de abrir hasta que la enciendas otra vez."
                : "Su enlace vuelve a abrir su cuenta."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
