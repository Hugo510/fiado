import type { NextConfig } from "next";

// Exportación estática: el sitio se sirve desde S3 y CloudFront, sin servidor.
// cacheComponents y partialPrefetching no son compatibles con output: "export".
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};

export default nextConfig;
