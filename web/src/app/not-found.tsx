import type { Metadata } from "next";
import Link from "next/link";
import { PublicPage } from "@/components/PublicPage";
import { CLASE_PRINCIPAL } from "@/components/ui/botones";

export const metadata: Metadata = { title: "No encontramos esa página · Fiado" };

/**
 * Página de lo que no existe. La exportación estática la deja en /404.html y
 * CloudFront la sirve, con estado 404, para cualquier dirección sin archivo.
 * No pide sesión ni muestra datos: también la ve un cliente con un enlace mal copiado.
 */
export default function NotFound() {
  return (
    <PublicPage>
      <div className="mt-5 grid animate-rise gap-3">
        <p className="text-etiqueta text-tinta-suave">Error 404</p>
        <h1 className="text-titular">No encontramos esa página</h1>
        <p>La dirección está mal escrita o la página ya no existe.</p>
        <p className="text-tinta-suave">
          Si llegaste por un enlace que te compartió la tienda, pídele que te lo mande de nuevo.
        </p>
        <Link href="/" className={`${CLASE_PRINCIPAL} mt-3`}>
          Volver a la libreta
        </Link>
      </div>
    </PublicPage>
  );
}
