"use client";

import { CONTROL_ESCONDIDO, FOCO_DENTRO, MarcaCasilla } from "@/components/ui/Casilla";
import { CLASE_ENLACE } from "@/components/ui/botones";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { setTourHidden, setTourStep, useTour } from "@/lib/demo";
import { TOUR_STEPS } from "@/lib/tour";

/**
 * «Recorrido»: los cinco pasos para conocer la tienda de demostración. Cada
 * paso se marca solo al hacerlo (o a mano), el avance se guarda en este
 * navegador y la tarjeta se puede ocultar.
 */
export function TourCard({ className }: { className?: string }) {
  const { me } = useSession();
  const tour = useTour();
  if (!me?.store.demo) return null;

  if (tour.hidden) {
    return (
      <p className={className}>
        <button type="button" className={CLASE_ENLACE} onClick={() => setTourHidden(false)}>
          Mostrar el recorrido
        </button>
      </p>
    );
  }

  const done = tour.done.length;
  const next = TOUR_STEPS.find((step) => !tour.done.includes(step.id));
  return (
    <section
      aria-labelledby="recorrido"
      className={cx(
        "grid animate-rise gap-2 rounded-radio border-(length:--borde-ancho) border-tinta p-3",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 id="recorrido" className="text-subtitulo">
          Recorrido
        </h2>
        {done === TOUR_STEPS.length ? (
          <PastillaEstado tono="corriente">Recorrido completo</PastillaEstado>
        ) : (
          <PastillaEstado>
            {done} de {TOUR_STEPS.length} pasos
          </PastillaEstado>
        )}
      </div>
      <ol className="grid">
        {TOUR_STEPS.map((step, index) => {
          const checked = tour.done.includes(step.id);
          return (
            <li key={step.id}>
              <label
                className={cx(
                  "flex min-h-toque cursor-pointer items-start gap-3 rounded-radio py-2",
                  FOCO_DENTRO,
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => setTourStep(step.id, event.target.checked)}
                  className={CONTROL_ESCONDIDO}
                />
                <MarcaCasilla checked={checked} />
                <span className="grid min-w-0 flex-1">
                  <span className={cx("text-nombre", checked && "text-tinta-suave line-through")}>
                    {index + 1}. {step.title}
                  </span>
                  {step.id === next?.id && (
                    <span className="text-nota text-tinta-suave">{step.hint}</span>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        className={`${CLASE_ENLACE} justify-self-start`}
        onClick={() => setTourHidden(true)}
      >
        Ocultar el recorrido
      </button>
    </section>
  );
}
