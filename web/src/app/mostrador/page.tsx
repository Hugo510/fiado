import type { Metadata } from "next";
import { CounterModeScreen } from "@/features/bocina/CounterModeScreen";

export const metadata: Metadata = { title: "Modo mostrador · Fiado" };

export default function CounterModePage() {
  return <CounterModeScreen />;
}
