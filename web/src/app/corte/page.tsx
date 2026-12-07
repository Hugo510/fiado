import type { Metadata } from "next";
import { SummaryScreen } from "@/features/corte/SummaryScreen";

export const metadata: Metadata = { title: "Corte · Fiado" };

export default function SummaryPage() {
  return <SummaryScreen />;
}
