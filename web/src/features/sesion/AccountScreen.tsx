"use client";

import { Bell, BellOff, ChevronRight, LogOut, Monitor, Moon, ShieldCheck, Store, Sun } from "lucide-react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { Pill } from "@/components/ui/Pill";
import { playPaidChime } from "@/features/mostrador/chime";
import { cx } from "@/lib/cx";
import { useSound, useTheme, type Theme } from "@/lib/preferences";
import { useSession } from "./SessionProvider";

const THEMES: ReadonlyArray<readonly [Theme, string, typeof Sun]> = [
  ["system", "Automático", Monitor],
  ["light", "Claro", Sun],
  ["dark", "Oscuro", Moon],
];

/** Cuenta: quién usa la aplicación, preferencias del dispositivo y salida. */
export function AccountScreen() {
  return (
    <AppShell>
      <Account />
    </AppShell>
  );
}

function Account() {
  const { me, isOwner, signOut } = useSession();
  const [theme, setTheme] = useTheme();
  const [sound, setSound] = useSound();

  return (
    <>
      <header className="pt-safe pb-4">
        <h1 className="pt-3 font-display text-[2rem] leading-tight font-semibold tracking-tight">
          Cuenta
        </h1>
      </header>

      <div className="grid animate-rise gap-4">
        <section className="flex items-center gap-4 rounded-3xl border border-line bg-surface p-4 shadow-card">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-brand text-on-brand">
            <Store className="size-7" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold">{me?.store.name}</p>
            <p className="truncate text-sm text-muted">{me?.user.email ?? "Sesión iniciada"}</p>
          </div>
          <Pill tone="brand">{isOwner ? "Dueño" : "Empleado"}</Pill>
        </section>

        <section
          aria-labelledby="apariencia"
          className="rounded-3xl border border-line bg-surface p-4 shadow-card"
        >
          <h2 id="apariencia" className="mb-3 font-semibold">
            Apariencia
          </h2>
          <div role="radiogroup" aria-labelledby="apariencia" className="grid grid-cols-3 gap-2">
            {THEMES.map(([value, label, Icon]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                onClick={() => setTheme(value)}
                className={cx(
                  "grid min-h-18 place-items-center gap-1 rounded-2xl border p-2 text-sm font-semibold transition-colors duration-150",
                  theme === value
                    ? "border-brand bg-brand-soft text-brand-strong"
                    : "border-line text-muted hover:text-ink",
                )}
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-3xl border border-line bg-surface p-4 shadow-card">
          <label className="flex cursor-pointer items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-surface-2 text-muted">
              {sound ? <Bell className="size-5" aria-hidden /> : <BellOff className="size-5" aria-hidden />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">Sonido al recibir un pago</span>
              <span className="block text-sm text-muted">
                Una campanita cuando el cliente paga, además del aviso en pantalla.
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={sound}
              onChange={(event) => {
                setSound(event.target.checked);
                if (event.target.checked) playPaidChime();
              }}
              className="peer sr-only"
            />
            <span
              aria-hidden
              className="relative h-8 w-14 shrink-0 rounded-full bg-line transition-colors duration-200 peer-checked:bg-brand peer-focus-visible:ring-4 peer-focus-visible:ring-brand/30 after:absolute after:top-1 after:left-1 after:size-6 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-200 peer-checked:after:translate-x-6"
            />
          </label>
        </section>

        <Link
          href="/privacidad/"
          className="flex min-h-16 items-center gap-3 rounded-3xl border border-line bg-surface p-4 shadow-card active:scale-[0.985]"
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-surface-2 text-muted">
            <ShieldCheck className="size-5" aria-hidden />
          </span>
          <span className="flex-1 font-semibold">Aviso de privacidad</span>
          <ChevronRight className="size-5 text-muted" aria-hidden />
        </Link>

        <Button
          variant="danger"
          block
          onClick={() => void signOut()}
          icon={<LogOut className="size-5" aria-hidden />}
        >
          Cerrar sesión
        </Button>

        <p className="text-center text-xs text-muted">
          Fiado · versión {process.env.NEXT_PUBLIC_BUILD_ID ?? "local"}
        </p>
      </div>
    </>
  );
}
