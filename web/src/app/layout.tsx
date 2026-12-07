import type { Metadata, Viewport } from "next";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ServiceWorker } from "@/components/ServiceWorker";
import { ToastProvider } from "@/components/ui/Toasts";
import { MostradorProvider } from "@/features/mostrador/MostradorProvider";
import { SessionProvider } from "@/features/sesion/SessionProvider";
import { THEME_BOOT_SCRIPT } from "@/lib/preferences";
import "./globals.css";

// Las fuentes viven en public/fonts y se declaran con @font-face en tokens.css.
const FONTS = [
  "atkinson-hyperlegible-next-latin-400-normal.woff2",
  "atkinson-hyperlegible-next-latin-700-normal.woff2",
  "atkinson-hyperlegible-mono-latin-700-normal.woff2",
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
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbf5ec" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1310" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es-MX" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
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
