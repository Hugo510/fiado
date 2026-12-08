import type { Metadata, Viewport } from "next";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ServiceWorker } from "@/components/ServiceWorker";
import { ToastProvider } from "@/components/ui/Toasts";
import { DemoBand } from "@/features/demo/DemoBand";
import { MostradorProvider } from "@/features/mostrador/MostradorProvider";
import { SessionProvider } from "@/features/sesion/SessionProvider";
import "./globals.css";

// Las fuentes viven en public/fonts y se declaran con @font-face en tokens.css.
// Se precargan los tres pesos de Nunito: toda la interfaz usa 700, 800 y 900.
const FONTS = [
  "nunito-latin-700-normal.woff2",
  "nunito-latin-800-normal.woff2",
  "nunito-latin-900-normal.woff2",
];
const OG_IMAGE = "/fiado-og-1200x630.png";

export const metadata: Metadata = {
  title: "Fiado",
  description: "Libreta de fiado con cobro CoDi",
  applicationName: "Fiado",
  appleWebApp: { capable: true, title: "Fiado", statusBarStyle: "default" },
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  openGraph: {
    title: "Fiado",
    description: "Libreta de fiado con cobro CoDi",
    type: "website",
    locale: "es_MX",
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "Fiado" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Fiado",
    description: "Libreta de fiado con cobro CoDi",
    images: [OG_IMAGE],
  },
  icons: {
    icon: [
      { url: "/icons/favicon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Solo tema claro. El color de la barra del sistema es el mismo del manifiesto.
  colorScheme: "light",
  themeColor: "#d2440d",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es-MX">
      <head>
        {FONTS.map((font) => (
          <link
            key={font}
            rel="preload"
            href={`/fonts/${font}`}
            as="font"
            type="font/woff2"
            crossOrigin="anonymous"
          />
        ))}
      </head>
      <body>
        <SessionProvider>
          <ToastProvider>
            <MostradorProvider>
              <DemoBand />
              <OfflineBanner />
              {children}
            </MostradorProvider>
          </ToastProvider>
        </SessionProvider>
        <ServiceWorker />
      </body>
    </html>
  );
}
