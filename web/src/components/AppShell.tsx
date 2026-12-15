"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { BarraInferior } from "@/components/ui/BarraInferior";
import { CLASE_CUADRADO } from "@/components/ui/botones";
import { LoadError } from "@/components/ui/Feedback";
import { ActivarBocina } from "@/features/bocina/ActivarBocina";
import { AvisoCuentaCobro } from "@/features/tiendas/AvisoCuentaCobro";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";

interface AppShellProps {
  /** Título de una pantalla con regreso; va centrado entre el botón y el margen. */
  readonly title?: string;
  /** Ruta a la que vuelve el botón cuadrado. Sin ella se muestran el logo y las pestañas. */
  readonly back?: string;
  /** A dónde vuelve, dicho con palabras: «Volver a la libreta». */
  readonly backLabel?: string;
  /**
   * La acción de la pantalla. En vertical es una barra fija a todo el ancho sobre
   * las pestañas; con menú lateral flota abajo a la derecha.
   */
  readonly floating?: ReactNode;
  /** La pantalla reparte su contenido en dos columnas en escritorio. */
  readonly wide?: boolean;
  readonly ownerOnly?: boolean;
  readonly children: ReactNode;
}

/** Marco de las pantallas con sesión: guarda de acceso, encabezado y pestañas. */
export function AppShell({
  title,
  back,
  backLabel = "Volver",
  floating,
  wide = false,
  ownerOnly = false,
  children,
}: AppShellProps) {
  const { status, isOwner, me, refresh } = useSession();
  const router = useRouter();
  const forbidden = status === "signedIn" && ownerOnly && !isOwner;

  useEffect(() => {
    if (status === "signedOut") router.replace("/entrar/");
    // Entró pero aún no da de alta su tienda: ahí es a donde va.
    else if (status === "noStore") router.replace("/registro/");
    else if (forbidden) router.replace("/");
  }, [status, forbidden, router]);

  if (status === "unavailable") {
    return (
      <main className="ancho-contenido grid min-h-pantalla content-center px-5">
        <LoadError
          error={new Error("Revisa tu conexión a internet y vuelve a intentarlo.")}
          onRetry={() => void refresh()}
        />
      </main>
    );
  }
  if (status !== "signedIn" || forbidden) return <Splash />;

  const ancho = cx("ancho-contenido", wide && "ancho-doble");
  return (
    <div className="flex min-h-pantalla w-full flex-col lateral:pl-(--ancho-lateral) apaisado:pr-[env(safe-area-inset-right)]">
      <header
        className={cx(
          ancho,
          "pt-safe sticky top-(--alto-franja) z-20 flex min-h-toque items-center justify-between gap-3 bg-fondo px-5 pb-2",
          // En escritorio el logo y el negocio viven en el menú lateral.
          !back && "escritorio:hidden",
        )}
      >
        {back ? (
          <>
            <Link href={back} aria-label={backLabel} className={CLASE_CUADRADO}>
              <ChevronLeft className="size-5" strokeWidth={3.2} aria-hidden />
            </Link>
            <h1 className="min-w-0 flex-1 text-center text-subtitulo break-words">{title}</h1>
            <span aria-hidden className="w-cuadrado shrink-0" />
          </>
        ) : (
          <>
            <Logo className="h-7 shrink-0" />
            <div className="flex min-w-0 items-center gap-2">
              {me?.store.name && (
                <p className="inline-flex min-h-8 min-w-0 items-center rounded-total border-(length:--borde-ancho) border-borde px-3 text-nota font-extrabold text-tinta-suave">
                  <span className="truncate">{me.store.name}</span>
                </p>
              )}
              {/* El navegador pide un toque antes de dejar sonar: aquí se pide sin empujar la lista. */}
              <ActivarBocina compacto />
            </div>
          </>
        )}
      </header>

      <main
        className={cx(
          ancho,
          "flex flex-1 flex-col px-5 pt-1 escritorio:pt-5",
          back ? "pb-5" : floating ? "pb-44 lateral:pb-28" : "pb-28 lateral:pb-5",
        )}
      >
        {/* En escritorio no hay cabecera: la bocina se pide arriba del contenido. */}
        {!back && (
          <div className="hidden escritorio:block">
            <ActivarBocina className="mb-3" />
          </div>
        )}
        {!back && <AvisoCuentaCobro className="mb-3" />}
        {children}
      </main>

      {floating && !back && (
        <div
          data-barra-accion
          className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--alto-barra)+env(safe-area-inset-bottom))] z-30 border-t-(length:--borde-ancho) border-borde bg-fondo py-2 lateral:bottom-5 lateral:left-(--ancho-lateral) lateral:border-t-0 lateral:bg-transparent lateral:py-0 apaisado:right-[env(safe-area-inset-right)]"
        >
          <div className={cx(ancho, "flex justify-end px-5")}>
            <div className="pointer-events-auto w-full lateral:w-auto">{floating}</div>
          </div>
        </div>
      )}
      <BarraInferior isOwner={isOwner} storeName={me?.store.name} soloEscritorio={Boolean(back)} />
    </div>
  );
}

/** Pantalla de espera mientras se sabe quién es el usuario. */
export function Splash() {
  return (
    <div
      className="grid min-h-pantalla animate-pulse place-items-center"
      role="status"
      aria-label="Cargando"
    >
      <Logo className="h-10" />
    </div>
  );
}
