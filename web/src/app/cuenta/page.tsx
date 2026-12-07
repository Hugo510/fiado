import type { Metadata } from "next";
import { AccountScreen } from "@/features/sesion/AccountScreen";

export const metadata: Metadata = { title: "Cuenta · Fiado" };

export default function AccountPage() {
  return <AccountScreen />;
}
