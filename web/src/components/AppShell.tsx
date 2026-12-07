"use client";

import { ArrowLeft, NotebookPen, ReceiptText, UserRound, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { LoadError } from "@/components/ui/Feedback";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";

interface AppShellProps {
  readonly title?: string;
  /** Ruta a la que vuelve la flecha. Sin ella se muestran las pestañas. */
  readonly back?: string;
  readonly action?: ReactNode;
  readonly ownerOnly?: boolean;
  readonly children: ReactNode;
}

const TABS = [
  { href: "/", label: "Clientes", icon: UsersRound, ownerOnly: false },
  { href: "/corte/", label: "Corte", icon: ReceiptText, ownerOnly: true },
  { href: "/cuenta/", label: "Cuenta", icon: UserRound, ownerOnly: false },
] as const;

/** Marco de las pantallas con sesión: guarda de acceso, barra superior y pestañas. */
export function AppShell({ title, back, action, ownerOnly = false, children }: AppShellProps) {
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
      {(title || back) && (
        <header className="pt-safe sticky top-0 z-20 flex items-center gap-1 bg-paper/85 px-3 pb-2 backdrop-blur-md">
          {back ? (
            <Link
              href={back}
              aria-label="Volver"
              className="grid size-11 place-items-center rounded-full text-ink transition-colors hover:bg-surface-2 active:scale-95"
            >
              <ArrowLeft className="size-5" aria-hidden />
            </Link>
          ) : (
            <span className="w-2" />
          )}
          <h1 className="min-w-0 flex-1 truncate font-display text-xl font-semibold tracking-tight">
            {title}
          </h1>
          {action}
        </header>
      )}

      <main className={cx("flex-1 px-4", back ? "pb-8" : "pb-28")}>{children}</main>

      {!back && (
        <nav
          aria-label="Secciones"
          className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/90 backdrop-blur-md"
        >
          <ul className="mx-auto flex max-w-xl justify-around px-2 pt-1.5">
            {TABS.filter((tab) => !tab.ownerOnly || isOwner).map((tab) => {
              const active = pathname === tab.href || pathname === tab.href.replace(/\/$/, "");
              const Icon = tab.icon;
              return (
                <li key={tab.href} className="flex-1">
                  <Link
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "mx-auto flex min-h-13 w-full max-w-28 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-semibold transition-colors",
                      active ? "text-brand-strong" : "text-muted hover:text-ink",
                    )}
                  >
                    <span
                      className={cx(
                        "grid h-8 w-14 place-items-center rounded-full transition-colors duration-200",
                        active && "bg-brand-soft",
                      )}
                    >
                      <Icon className="size-5" aria-hidden />
                    </span>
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
    <div className="grid min-h-dvh place-items-center" role="status" aria-label="Cargando">
      <span className="grid size-20 animate-pulse place-items-center rounded-[28px] bg-brand text-on-brand shadow-float">
        <NotebookPen className="size-9" aria-hidden />
      </span>
    </div>
  );
}
