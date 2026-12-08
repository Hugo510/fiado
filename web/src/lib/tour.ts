/**
 * El recorrido de la tienda de demostración: cinco pasos cuyo avance se guarda
 * en el navegador. Aquí solo hay datos y funciones puras.
 */

export const TOUR_STEPS = [
  {
    id: "anotar",
    title: "Anota un fiado",
    hint: "Toca «Anotar fiado», elige un cliente y escribe qué se llevó y cuánto.",
  },
  {
    id: "cobrar",
    title: "Cobra una parte",
    hint: "Abre la cuenta de un cliente que deba, toca «Solo una parte» y cobra con código.",
  },
  {
    id: "cuenta",
    title: "Abre la cuenta del cliente",
    hint: "En la cuenta del cliente toca «Compartir su cuenta» y ábrela en otra pestaña: es lo que el cliente ve en su celular.",
  },
  {
    id: "pagar",
    title: "Paga o simula el pago",
    hint: "En el cobro pendiente toca «Simular que el cliente pagó». No se mueve dinero.",
  },
  {
    id: "comprobar",
    title: "Comprueba el folio",
    hint: "Abre el comprobante del pago y toca «Comprobar este folio en otra pestaña»: es lo que ve cualquiera con el enlace.",
  },
] as const;

export type TourStepId = (typeof TOUR_STEPS)[number]["id"];

export interface TourState {
  readonly done: readonly TourStepId[];
  readonly hidden: boolean;
}

export const TOUR_KEY = "fiado.recorrido";
export const EMPTY_TOUR: TourState = { done: [], hidden: false };
const STEP_IDS: readonly string[] = TOUR_STEPS.map((step) => step.id);

/** Lo guardado, tolerando lo que haya en el navegador. Función pura. */
export function parseTour(raw: string | null): TourState {
  if (!raw) return EMPTY_TOUR;
  try {
    const saved = JSON.parse(raw) as { done?: unknown; hidden?: unknown };
    const done = Array.isArray(saved.done)
      ? TOUR_STEPS.map((step) => step.id).filter((id) => (saved.done as unknown[]).includes(id))
      : [];
    return { done, hidden: saved.hidden === true };
  } catch {
    return EMPTY_TOUR;
  }
}

/** Marca o desmarca un paso. No cambia nada si ya estaba así. Función pura. */
export function withStep(state: TourState, id: string, done = true): TourState {
  if (!STEP_IDS.includes(id) || state.done.includes(id as TourStepId) === done) return state;
  const next = done
    ? TOUR_STEPS.map((step) => step.id).filter((each) => each === id || state.done.includes(each))
    : state.done.filter((each) => each !== id);
  return { ...state, done: next };
}
