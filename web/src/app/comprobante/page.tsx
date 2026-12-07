import type { Metadata } from "next";
import { Suspense } from "react";
import { Splash } from "@/components/AppShell";
import { ReceiptEntry } from "@/features/comprobantes/ReceiptEntry";

// Un comprobante es de quien lo paga: fuera de buscadores y sin Referer.
export const metadata: Metadata = {
  title: "Comprobante · Fiado",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

// Dentro de la tienda el comprobante llega en la dirección (?id=): con exportación estática no hay
// rutas dinámicas, y leer la dirección exige un límite de Suspense.
export default function ReceiptPage() {
  return (
    <Suspense fallback={<Splash />}>
      <ReceiptEntry />
    </Suspense>
  );
}
