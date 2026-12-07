import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Pago sin completar · Fiado" };

export default function PaymentCancelledPage() {
  return (
    <PublicPage>
      <div className="mt-5 grid animate-rise gap-3 rounded-radio-lg border-(length:--borde-ancho) border-borde p-5">
        <h1 className="text-titular">El pago no se completó</h1>
        <p>No se hizo ningún cargo. Si quieres pagar, abre de nuevo el link que te envió la tienda.</p>
      </div>
    </PublicPage>
  );
}
