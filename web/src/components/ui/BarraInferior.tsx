"use client";

import { ChartColumn, ReceiptText, Settings, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/Logo";
import { cx } from "@/lib/cx";
import { TRAZO } from "./botones";

const TABS = [
  { href: "/", label: "Clientes", icon: UsersRound, ownerOnly: false },
  { href: "/tablero/", label: "En la calle", icon: ChartColumn, ownerOnly: true },
  { href: "/corte/", label: "Corte", icon: ReceiptText, ownerOnly: true },
  // «Cuenta» se queda para la del cliente: esta pestaña son los ajustes.
  { href: "/cuenta/", label: "Ajustes", icon: Settings, ownerOnly: false },
] as const;

interface Props {
  readonly isOwner: boolean;
  readonly storeName?: string;
  /** Pantallas con regreso: en teléfono no llevan pestañas; en escritorio el menú sigue a la vista. */
  readonly soloEscritorio?: boolean;
}

/**
 * La navegación de la app. En teléfono y tableta vertical son pestañas abajo;
 * en escritorio, un menú lateral con el logo, y con el teléfono acostado, un
 * riel angosto a la izquierda para no quitarle alto a la lista. La activa lleva su ícono en una
 * pastilla y su palabra en paprika.
 */
export function BarraInferior({ isOwner, storeName, soloEscritorio = false }: Props) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Secciones"
      className={cx(
        "fixed inset-x-0 bottom-0 z-30 border-t-(length:--borde-ancho) border-borde bg-fondo pb-[env(safe-area-inset-bottom)]",
        "lateral:inset-y-0 lateral:top-(--alto-franja) lateral:right-auto lateral:w-(--ancho-lateral) lateral:border-t-0 lateral:border-r-(length:--borde-ancho) lateral:pb-0",
        "apaisado:pl-[env(safe-area-inset-left)] escritorio:p-5",
        soloEscritorio && "hidden lateral:block",
      )}
    >
      <div className="hidden gap-3 pb-5 escritorio:grid">
        <Logo className="h-8 justify-self-start" />
        {storeName && (
          <p className="inline-flex min-h-8 items-center justify-self-start rounded-total border-(length:--borde-ancho) border-borde px-3 text-nota font-extrabold text-tinta-suave">
            <span className="break-words">{storeName}</span>
          </p>
        )}
      </div>
      <ul className="ancho-contenido flex px-3 lateral:h-full lateral:flex-col lateral:justify-center lateral:px-0 escritorio:h-auto escritorio:justify-start escritorio:gap-2">
        {TABS.filter((tab) => !tab.ownerOnly || isOwner).map((tab) => {
          const active = pathname === tab.href || pathname === tab.href.replace(/\/$/, "");
          const Icon = tab.icon;
          return (
            <li key={tab.href} className="flex-1 lateral:flex-none">
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-barra w-full flex-col items-center justify-center gap-0.5 text-nota",
                  "escritorio:min-h-toque escritorio:flex-row escritorio:justify-start escritorio:gap-3 escritorio:rounded-radio escritorio:text-etiqueta",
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
