import type { ReactNode } from "react";

/** Tarjeta del cobro: borde y canto de tinta, con su etiqueta amarilla montada arriba. */
export function TarjetaCodigo({ etiqueta, children }: { etiqueta: string; children: ReactNode }) {
  return (
    <section className="relative mt-4 grid justify-items-center rounded-radio-lg border-(length:--borde-ancho) border-tinta bg-fondo px-5 pt-6 pb-5 relieve relieve-lg relieve-tinta-plana">
      <p className="absolute top-0 inline-flex min-h-8 -translate-y-1/2 items-center rounded-total border-(length:--borde-ancho) border-tinta bg-amarillo px-3 text-etiqueta font-black text-tinta">
        {etiqueta}
      </p>
      {children}
    </section>
  );
}
