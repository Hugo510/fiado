import type { Metadata } from "next";
import { Suspense } from "react";
import { Splash } from "@/components/AppShell";
import { ChargeScreen } from "@/features/cobros/ChargeScreen";

export const metadata: Metadata = { title: "Cobro · Fiado" };

export default function ChargePage() {
  return (
    <Suspense fallback={<Splash />}>
      <ChargeScreen />
    </Suspense>
  );
}
