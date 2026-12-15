import type { Metadata } from "next";
import { RegisterScreen } from "@/features/tiendas/RegisterScreen";

export const metadata: Metadata = { title: "Registrar mi tienda · Fiado" };

export default function RegisterPage() {
  return <RegisterScreen />;
}
