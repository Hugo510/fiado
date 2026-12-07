import type { Metadata } from "next";
import { SignInScreen } from "@/features/sesion/SignInScreen";

export const metadata: Metadata = { title: "Entrar · Fiado" };

export default function SignInPage() {
  return <SignInScreen />;
}
