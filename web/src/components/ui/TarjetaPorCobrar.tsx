import type { ReactNode } from "react";

interface Props {
  readonly etiqueta: string;
  /** El total, normalmente un <Money size="grande">. */
  readonly children: ReactNode;
  /** Resumen en la pastilla blanca: «2 de 5 clientes deben». */
  readonly resumen?: string;
  /** Nombre de la sección para lectores de pantalla, si no basta la etiqueta. */
  readonly nombre?: string;
}

/**
 * El bloque paprika de la Libreta y de Mi cuenta. Las formas de fondo son decoración de la
 * marca y quedan recortadas por la tarjeta. El sol va en la esquina, arriba del renglón
 * de la cifra: los centavos blancos no se leen sobre el amarillo.
 */
export function TarjetaPorCobrar({ etiqueta, children, resumen, nombre }: Props) {
  return (
    <section
      aria-label={nombre ?? etiqueta}
      className="relative overflow-hidden rounded-radio-lg bg-paprika px-5 pt-4 pb-5 text-sobre-paprika relieve relieve-lg relieve-paprika"
    >
      <svg viewBox="0 0 170 170" aria-hidden className="absolute -top-14 -right-10 size-36">
        <circle cx="85" cy="85" r="85" className="fill-paprika-claro" />
        <circle cx="85" cy="85" r="46" className="fill-amarillo" />
      </svg>
      <svg viewBox="0 0 64 64" aria-hidden className="absolute right-7 -bottom-5 size-16">
        <rect width="64" height="64" rx="16" transform="rotate(14 32 32)" className="fill-paprika-canto" />
      </svg>
      <p className="relative text-etiqueta">{etiqueta}</p>
      <p className="relative">{children}</p>
      {resumen && (
        <p className="relative mt-2 inline-flex min-h-8 items-center rounded-total bg-fondo px-3 py-1 text-etiqueta text-tinta">
          {resumen}
        </p>
      )}
    </section>
  );
}
