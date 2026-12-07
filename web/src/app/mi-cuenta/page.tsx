import type { Metadata } from "next";
import { MyAccountScreen } from "@/features/micuenta/MyAccountScreen";

// Página privada de un cliente: fuera de buscadores y sin Referer hacia otros sitios.
export const metadata: Metadata = {
  title: "Mi cuenta · Fiado",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default function MyAccountPage() {
  return <MyAccountScreen />;
}
