"use client";

import { ReceiptText, UserRound, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/lib/cx";
import { TRAZO } from "./botones";

const TABS = [
  { href: "/", label: "Clientes", icon: UsersRound, ownerOnly: false },
  { href: "/corte/", label: "Corte", icon: ReceiptText, ownerOnly: true },
  { href: "/cuenta/", label: "Cuenta", icon: UserRound, ownerOnly: false },
] as const;

/** Las pestañas de la app. La activa lleva su ícono en una pastilla y su palabra en paprika. */
export function BarraInferior({ isOwner }: { isOwner: boolean }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Secciones"
      className="fixed inset-x-0 bottom-0 z-30 border-t-(length:--borde-ancho) border-borde bg-fondo pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="mx-auto flex max-w-xl px-3">
        {TABS.filter((tab) => !tab.ownerOnly || isOwner).map((tab) => {
          const active = pathname === tab.href || pathname === tab.href.replace(/\/$/, "");
          const Icon = tab.icon;
          return (
            <li key={tab.href} className="flex-1">
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-barra w-full flex-col items-center justify-center gap-0.5 text-nota",
                  active ? "font-black text-paprika" : "font-extrabold text-tinta-suave",
                )}
              >
                <span
                  className={cx(
                    "inline-flex h-8 w-13 items-center justify-center rounded-radio-sm",
                    active && "bg-paprika-tenue",
                  )}
                >
                  <Icon className="size-5" strokeWidth={TRAZO} aria-hidden />
                </span>
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
