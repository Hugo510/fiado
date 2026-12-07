import { Undo2 } from "lucide-react";
import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Pago sin completar · Fiado" };

export default function PaymentCancelledPage() {
  return (
    <PublicPage>
      <div className="grid animate-rise justify-items-center gap-4 pt-16 text-center">
        <span className="grid size-24 place-items-center rounded-full bg-surface-2 text-muted">
          <Undo2 className="size-11" aria-hidden />
        </span>
        <h1 className="font-display text-3xl font-semibold tracking-tight">
          El pago no se completó
        </h1>
        <p className="max-w-xs text-muted">
          No se hizo ningún cargo. Si quieres pagar, abre de nuevo el link que te envió la tienda.
        </p>
      </div>
    </PublicPage>
  );
}
