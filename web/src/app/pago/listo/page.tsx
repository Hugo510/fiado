import { Palomita } from "@/components/ui/Palomita";
import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Pago recibido · Fiado" };

/** A donde vuelve el cliente tras pagar un link. No pide sesión ni muestra datos. */
export default function PaymentDonePage() {
  return (
    <PublicPage>
      <div className="mt-5 grid animate-rise gap-3 rounded-radio-lg bg-verde-tenue p-5">
        <h1 className="flex items-center gap-2 text-titular text-verde">
          <Palomita className="size-8 shrink-0" />
          Pagado
        </h1>
        <p>Gracias por tu pago. La tienda recibe el aviso en unos segundos. Ya puedes cerrar esta página.</p>
      </div>
    </PublicPage>
  );
}
