import type { Metadata } from "next";
import { AccountScreen } from "@/features/sesion/AccountScreen";

export const metadata: Metadata = { title: "Ajustes · Fiado" };

export default function AccountPage() {
  return <AccountScreen />;
}
