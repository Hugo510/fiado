import type { Metadata } from "next";
import { DashboardScreen } from "@/features/tablero/DashboardScreen";

export const metadata: Metadata = { title: "Fiado en la calle · Fiado" };

export default function DashboardPage() {
  return <DashboardScreen />;
}
