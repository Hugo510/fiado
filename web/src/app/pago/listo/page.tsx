import { Check } from "lucide-react";
import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Pago recibido · Fiado" };

/** A donde vuelve el cliente tras pagar un link. No pide sesión ni muestra datos. */
export default function PaymentDonePage() {
  return (
    <PublicPage>
      <div className="grid animate-rise gap-4 pt-6">
        <h1 className="flex items-center gap-2 text-titular text-pagado">
          <Check className="size-8 shrink-0" strokeWidth={3} aria-hidden />
          Pagado
        </h1>
        <p>Gracias por tu pago. La tienda recibe el aviso en unos segundos. Ya puedes cerrar esta página.</p>
      </div>
    </PublicPage>
  );
}
