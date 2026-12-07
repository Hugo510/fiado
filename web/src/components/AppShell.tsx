"use client";

import { ArrowLeft, ReceiptText, UserRound, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { LoadError } from "@/components/ui/Feedback";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";

interface AppShellProps {
  readonly title?: string;
  /** Ruta a la que vuelve la flecha. Sin ella se muestran las pestañas. */
  readonly back?: string;
  readonly action?: ReactNode;
  /** Acción principal de una pantalla con pestañas: queda abajo, al alcance del pulgar. */
  readonly footer?: ReactNode;
  readonly ownerOnly?: boolean;
  readonly children: ReactNode;
}

const TABS = [
  { href: "/", label: "Clientes", icon: UsersRound, ownerOnly: false },
  { href: "/corte/", label: "Corte", icon: ReceiptText, ownerOnly: true },
  { href: "/cuenta/", label: "Cuenta", icon: UserRound, ownerOnly: false },
] as const;

/** Marco de las pantallas con sesión: guarda de acceso, barra superior y pestañas. */
export function AppShell({ title, back, action, footer, ownerOnly = false, children }: AppShellProps) {
  const { status, isOwner, refresh } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const forbidden = status === "signedIn" && ownerOnly && !isOwner;

  useEffect(() => {
    if (status === "signedOut") router.replace("/entrar/");
    else if (forbidden) router.replace("/");
  }, [status, forbidden, router]);

  if (status === "unavailable") {
    return (
      <main className="grid min-h-dvh place-items-center">
        <LoadError
          error={new Error("Revisa tu conexión a internet y vuelve a intentarlo.")}
          onRetry={() => void refresh()}
        />
      </main>
    );
  }
  if (status !== "signedIn" || forbidden) return <Splash />;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
      <header className="pt-safe sticky top-0 z-20 flex min-h-toque items-center justify-between gap-4 bg-papel px-4 pb-2">
        <Logo className="h-7" />
        {action}
      </header>

      <main className={cx("flex-1 px-4", back ? "pb-6" : footer ? "pb-44" : "pb-24")}>
        {back && (
          <Link
            href={back}
            className="-ml-2 inline-flex min-h-toque items-center gap-2 px-2 text-etiqueta text-paprika"
          >
            <ArrowLeft className="size-5" aria-hidden />
            Atrás
          </Link>
        )}
        {title && <h1 className="pb-4 text-titular">{title}</h1>}
        {children}
      </main>

      {!back && (
        <nav
          aria-label="Secciones"
          className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-renglon bg-superficie"
        >
          {footer && (
            <div className="mx-auto max-w-xl border-b border-renglon bg-papel px-4 py-2">{footer}</div>
          )}
          <ul className="mx-auto flex max-w-xl justify-around px-2">
            {TABS.filter((tab) => !tab.ownerOnly || isOwner).map((tab) => {
              const active = pathname === tab.href || pathname === tab.href.replace(/\/$/, "");
              const Icon = tab.icon;
              return (
                <li key={tab.href} className="flex-1">
                  <Link
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex min-h-14 w-full flex-col items-center justify-center border-t-3 text-nota",
                      active
                        ? "border-tinta font-bold text-tinta"
                        : "border-transparent text-tinta-suave",
                    )}
                  >
                    <Icon className="size-5" aria-hidden />
                    {tab.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </div>
  );
}

/** Pantalla de espera mientras se sabe quién es el usuario. */
export function Splash() {
  return (
    <div className="grid min-h-dvh animate-pulse place-items-center" role="status" aria-label="Cargando">
      <Logo className="h-10" />
    </div>
  );
}
