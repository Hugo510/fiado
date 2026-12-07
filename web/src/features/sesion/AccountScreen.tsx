"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { BotonSecundario, TRAZO } from "@/components/ui/botones";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { StoreSettingsSection } from "@/features/ajustes/StoreSettingsSection";
import { playPaidChime } from "@/features/mostrador/chime";
import { cx } from "@/lib/cx";
import { useSound } from "@/lib/preferences";
import { useSession } from "./SessionProvider";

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
  const [sound, setSound] = useSound();

  return (
    <>
      <h1 className="pb-3 text-titular">Cuenta</h1>

      <div className="grid animate-rise gap-3">
        <section className="grid gap-1 rounded-radio border-(length:--borde-ancho) border-borde p-3">
          <p className="text-subtitulo break-words">{me?.store.name}</p>
          <p className="text-nota break-words text-tinta-suave">{me?.user.email ?? "Sesión iniciada"}</p>
          <p className="text-etiqueta">{isOwner ? "Dueño" : "Empleado"}</p>
        </section>

        <label className="flex min-h-toque cursor-pointer items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
          <span className="min-w-0 flex-1">
            <span className="block text-nombre">Sonido al recibir un pago</span>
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
            className="size-6 shrink-0"
          />
        </label>

        {isOwner && <StoreSettingsSection />}

        <Link href="/privacidad/" className={cx(CLASE_FILA, "pl-3")}>
          <span className="flex-1 text-nombre">Aviso de privacidad</span>
          <ChevronRight className="size-5 text-tinta" strokeWidth={TRAZO} aria-hidden />
        </Link>

        <BotonSecundario onClick={() => void signOut()}>Cerrar sesión</BotonSecundario>

        <p className="text-center text-nota text-tinta-suave">
          Fiado · versión {process.env.NEXT_PUBLIC_BUILD_ID ?? "local"}
        </p>
      </div>
    </>
  );
}
