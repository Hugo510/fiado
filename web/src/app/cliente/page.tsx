import type { Metadata } from "next";
import { Suspense } from "react";
import { Splash } from "@/components/AppShell";
import { CustomerScreen } from "@/features/clientes/CustomerScreen";

export const metadata: Metadata = { title: "Cuenta del cliente · Fiado" };

// El cliente llega en la dirección (?id=): con exportación estática no hay
// rutas dinámicas, y leer la dirección exige un límite de Suspense.
export default function CustomerPage() {
  return (
    <Suspense fallback={<Splash />}>
      <CustomerScreen />
    </Suspense>
  );
}
