import type { Metadata } from "next";
import { Suspense } from "react";
import { Splash } from "@/components/AppShell";
import { ReceiptScreen } from "@/features/comprobantes/ReceiptScreen";

export const metadata: Metadata = { title: "Comprobante · Fiado" };

// El comprobante llega en la dirección (?id=): con exportación estática no hay
// rutas dinámicas, y leer la dirección exige un límite de Suspense.
export default function ReceiptPage() {
  return (
    <Suspense fallback={<Splash />}>
      <ReceiptScreen />
    </Suspense>
  );
}
