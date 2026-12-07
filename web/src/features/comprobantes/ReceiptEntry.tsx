"use client";

import { Splash } from "@/components/AppShell";
import { useFragment } from "@/lib/useFragment";
import { PublicReceiptCheck } from "./PublicReceiptCheck";
import { ReceiptScreen } from "./ReceiptScreen";

/**
 * /comprobante/ sirve a dos lectores: con `#r=<token>` es la comprobación
 * pública, sin sesión; con `?id=` es el comprobante dentro de la tienda.
 */
export function ReceiptEntry() {
  const token = useFragment("r");
  if (token === null) return <Splash />;
  return token ? <PublicReceiptCheck token={token} /> : <ReceiptScreen />;
}
