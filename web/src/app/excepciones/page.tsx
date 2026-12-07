import type { Metadata } from "next";
import { ExceptionsScreen } from "@/features/excepciones/ExceptionsScreen";

export const metadata: Metadata = { title: "Por revisar · Fiado" };

export default function ExceptionsPage() {
  return <ExceptionsScreen />;
}
