"use client";

import { useState } from "react";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toasts";
import { useSession } from "@/features/sesion/SessionProvider";
import { restartTour } from "@/lib/demo";

/**
 * «Restablecer la demostración»: borra lo hecho y vuelve a sembrar la tienda.
 * Solo la dueña, solo en la tienda de demostración. El servidor exige que se
 * nombre el negocio: se manda el que él mismo dijo.
 */
export function ResetDemoSection() {
  const { api, me, isOwner } = useSession();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (!me?.store.demo || !isOwner) return null;

  const reset = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/demo/reset", { method: "POST", body: { storeId: me.store.id } });
      restartTour();
      setConfirming(false);
      toast("Demostración restablecida");
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="demostracion"
      className="grid gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3"
    >
      <h2 id="demostracion" className="text-subtitulo">
        Tienda de demostración
      </h2>
      <p className="text-nota text-tinta-suave">
        Todo lo que ves es ficticio. Se restablece sola cada noche; también puedes dejarla como
        nueva ahora.
      </p>
      <BotonSecundario onClick={() => setConfirming(true)}>
        Restablecer la demostración
      </BotonSecundario>

      <Sheet
        open={confirming}
        onClose={() => setConfirming(false)}
        title="¿Restablecer la demostración?"
        description="Se borra todo lo anotado y cobrado en esta tienda de demostración y vuelven los clientes del inicio. No se puede deshacer."
      >
        <div className="grid gap-3 pb-5">
          <ErrorNote error={error} />
          <BotonPrincipal busy={busy} onClick={() => void reset()}>
            Sí, restablecer la demostración
          </BotonPrincipal>
          <button
            type="button"
            className={`${CLASE_ENLACE} justify-self-center`}
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            No restablecer
          </button>
        </div>
      </Sheet>
    </section>
  );
}
