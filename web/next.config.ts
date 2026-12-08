import type { NextConfig } from "next";

// Identifica cada compilación. El service worker lo usa para nombrar su caché,
// así un despliegue nuevo descarta la interfaz guardada del anterior.
const buildId = process.env.FIADO_BUILD_ID ?? Date.now().toString(36);

// Exportación estática: el sitio se sirve desde S3 y CloudFront, sin servidor.
// cacheComponents y partialPrefetching no son compatibles con output: "export".
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  devIndicators: false,
  // Solo en desarrollo: el entorno de demostración compila en su propia carpeta
  // para poder correr junto al normal.
  ...(process.env.FIADO_NEXT_DIST ? { distDir: process.env.FIADO_NEXT_DIST } : {}),
  env: { NEXT_PUBLIC_BUILD_ID: buildId },
  // Tailwind 4 con el cargador de Turbopack, como indica la guía de Next.js.
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"] },
    },
  },
};

export default nextConfig;
