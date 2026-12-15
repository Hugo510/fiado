"use client";

import { MarcaCasilla } from "@/components/ui/Casilla";
import { CLASE_ENLACE } from "@/components/ui/botones";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { setFirstStepsHidden, useFirstStepsHidden } from "@/lib/primerosPasos";
import type { Customer } from "@/lib/types";

/**
 * «Primeros pasos» de una tienda recién dada de alta, que arranca vacía. Cada
 * paso se marca solo con lo que ya hay en la libreta; no se marca a mano.
 */
export function PrimerosPasos({
  customers,
  onAddCustomer,
}: {
  customers: readonly Customer[] | undefined;
  onAddCustomer: () => void;
}) {
  const { me } = useSession();
  const hidden = useFirstStepsHidden();
  const account = me?.store.bankAccount;
  // Solo en tiendas dadas de alta aquí, y solo la dueña.
  if (!account || me?.user.role !== "owner" || !customers) return null;

  const steps = [
    {
      title: "Agrega a tu primer cliente",
      hint: "Solo pide su nombre y su celular, con su permiso.",
      done: customers.length > 0,
    },
    {
      title: "Anótale un fiado",
      hint: "Toca «Anotar fiado», elige al cliente y escribe cuánto se llevó.",
      done: customers.some((customer) => customer.owes),
    },
    {
      title: "Cobra con CoDi cuando tu cuenta esté activa",
      hint: account.canCollect
        ? "Tu cuenta ya está activa: abre la cuenta de un cliente y toca «Cobrar»."
        : `${account.notice ?? "Tu cuenta sigue en revisión."} Aquí mismo te avisamos.`,
      done: account.canCollect,
    },
  ];
  const done = steps.filter((step) => step.done).length;
  const complete = done === steps.length;
  const next = steps.find((step) => !step.done);

  if (hidden) {
    if (complete) return null;
    return (
      <p>
        <button type="button" className={CLASE_ENLACE} onClick={() => setFirstStepsHidden(false)}>
          Mostrar los primeros pasos
        </button>
      </p>
    );
  }

  return (
    <section
      aria-labelledby="primeros-pasos"
      className="grid animate-rise gap-2 rounded-radio border-(length:--borde-ancho) border-tinta p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id="primeros-pasos" className="text-subtitulo">
          Primeros pasos
        </h2>
        {complete ? (
          <PastillaEstado tono="corriente">Todo listo</PastillaEstado>
        ) : (
          <PastillaEstado>
            {done} de {steps.length} pasos
          </PastillaEstado>
        )}
      </div>
      <ol className="grid">
        {steps.map((step, index) => (
          <li key={step.title} className="flex items-start gap-3 py-2">
            <MarcaCasilla checked={step.done} />
            <span className="grid min-w-0 flex-1">
              <span className={cx("text-nombre", step.done && "text-tinta-suave line-through")}>
                <span className="sr-only">{step.done ? "Hecho: " : "Pendiente: "}</span>
                {index + 1}. {step.title}
              </span>
              {step === next && <span className="text-nota text-tinta-suave">{step.hint}</span>}
            </span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-x-5">
        {customers.length === 0 && (
          <button type="button" className={CLASE_ENLACE} onClick={onAddCustomer}>
            Agregar cliente
          </button>
        )}
        <button type="button" className={CLASE_ENLACE} onClick={() => setFirstStepsHidden(true)}>
          {complete ? "Quitar esta tarjeta" : "Ocultar los primeros pasos"}
        </button>
      </div>
    </section>
  );
}
