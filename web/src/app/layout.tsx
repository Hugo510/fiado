import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fiado",
  description: "Libreta de fiado con cobro CoDi",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es-MX">
      <body>{children}</body>
    </html>
  );
}
