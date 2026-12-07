import { CircleCheckBig } from "lucide-react";
import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Pago recibido · Fiado" };

/** A donde vuelve el cliente tras pagar un link. No pide sesión ni muestra datos. */
export default function PaymentDonePage() {
  return (
    <PublicPage>
      <div className="grid animate-rise justify-items-center gap-4 pt-16 text-center">
        <span className="grid size-24 animate-pop place-items-center rounded-full bg-ok-soft text-ok">
          <CircleCheckBig className="size-12" aria-hidden />
        </span>
        <h1 className="font-display text-3xl font-semibold tracking-tight">¡Gracias por tu pago!</h1>
        <p className="max-w-xs text-muted">
          La tienda recibe el aviso en unos segundos. Ya puedes cerrar esta página.
        </p>
      </div>
    </PublicPage>
  );
}
