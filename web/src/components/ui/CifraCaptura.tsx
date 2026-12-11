import { amountEntry, spokenAmount } from "@/lib/amount";
import { cx } from "@/lib/cx";

/** Raya que marca dónde cae la siguiente cifra: en los pesos o en los centavos. */
function Cursor() {
  return (
    <span
      data-cursor
      className="mx-[0.04em] inline-block h-[0.82em] w-[max(0.07em,3px)] shrink-0 self-center rounded-total bg-paprika animate-cursor"
    />
  );
}

/**
 * El monto mientras se captura con el teclado propio. Los pesos van primero y
 * llevan el cursor; los centavos se ven atenuados como sugerencia hasta que se
 * toca la tecla de centavos: entonces el cursor pasa a ellos y lo escrito se
 * resalta. Quien usa lector de pantalla oye el monto en palabras.
 */
export function CifraCaptura({ buffer, label }: { buffer: string; label: string }) {
  const entry = amountEntry(buffer);
  // La cifra se achica cuando crece el monto, para que nunca se corte.
  const size = entry.whole.length <= 3 ? 21 : entry.whole.length <= 5 ? 16 : 13;
  return (
    <div
      className="flex items-baseline text-cifra-xl apaisado:[--tope-cifra:3.5rem]"
      style={{ fontSize: `min(var(--tope-cifra, 5.25rem), ${size}cqw)` }}
    >
      <p aria-live="polite" aria-atomic className="sr-only">
        {label}: {spokenAmount(buffer)}
      </p>
      <span aria-hidden className="flex items-baseline" data-parte={entry.inCents ? "centavos" : "pesos"}>
        <span className="mr-1 text-[0.55em] tracking-normal text-paprika">$</span>
        <span className={cx(entry.wholeIsHint && "text-borde-fuerte")}>{entry.whole}</span>
        {!entry.inCents && <Cursor />}
        <span className="flex items-baseline text-[0.5em] tracking-normal">
          <span className={entry.inCents ? "text-tinta" : "text-borde-fuerte"}>.</span>
          <span className="text-tinta">{entry.centsTyped}</span>
          {entry.inCents && <Cursor />}
          <span className="text-borde-fuerte">{entry.centsHint}</span>
        </span>
      </span>
    </div>
  );
}
