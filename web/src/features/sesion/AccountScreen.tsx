"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { playPaidChime } from "@/features/mostrador/chime";
import { cx } from "@/lib/cx";
import { useSound, useTheme, type Theme } from "@/lib/preferences";
import { useSession } from "./SessionProvider";

const THEMES: ReadonlyArray<readonly [Theme, string]> = [
  ["system", "Automático"],
  ["light", "Claro"],
  ["dark", "Oscuro"],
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
      <h1 className="pb-4 text-titular">Cuenta</h1>

      <div className="grid animate-rise gap-4">
        <section className="grid rounded-radio border border-renglon bg-superficie p-4">
          <p className="truncate text-subtitulo">{me?.store.name}</p>
          <p className="truncate text-nota text-tinta-suave">{me?.user.email ?? "Sesión iniciada"}</p>
          <p className="text-etiqueta">{isOwner ? "Dueño" : "Empleado"}</p>
        </section>

        <section
          aria-labelledby="apariencia"
          className="grid gap-2 rounded-radio border border-renglon bg-superficie p-4"
        >
          <h2 id="apariencia" className="text-etiqueta">
            Apariencia
          </h2>
          <div role="radiogroup" aria-labelledby="apariencia" className="grid grid-cols-3 gap-2">
            {THEMES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                onClick={() => setTheme(value)}
                className={cx(
                  "min-h-toque rounded-radio border px-2 text-etiqueta",
                  theme === value
                    ? "border-2 border-tinta text-tinta"
                    : "border-renglon-fuerte font-normal text-tinta-suave",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-radio border border-renglon bg-superficie p-4">
          <label className="flex min-h-toque cursor-pointer items-center gap-4">
            <span className="min-w-0 flex-1">
              <span className="block font-bold">Sonido al recibir un pago</span>
              <span className="block text-nota text-tinta-suave">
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
              className="size-6 shrink-0 accent-paprika"
            />
          </label>
        </section>

        <Link
          href="/privacidad/"
          className="flex min-h-toque items-center gap-4 rounded-radio border border-renglon bg-superficie p-4"
        >
          <span className="flex-1 font-bold">Aviso de privacidad</span>
          <ChevronRight className="size-5 text-tinta" aria-hidden />
        </Link>

        <Button variant="secondary" block onClick={() => void signOut()}>
          Cerrar sesión
        </Button>

        <p className="text-center text-nota text-tinta-suave">
          Fiado · versión {process.env.NEXT_PUBLIC_BUILD_ID ?? "local"}
        </p>
      </div>
    </>
  );
}
