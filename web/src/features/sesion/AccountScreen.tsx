"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { BotonSecundario, TRAZO } from "@/components/ui/botones";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { StoreSettingsSection } from "@/features/ajustes/StoreSettingsSection";
import { BocinaSettings } from "@/features/bocina/BocinaSettings";
import { ResetDemoSection } from "@/features/demo/ResetDemoSection";
import { cx } from "@/lib/cx";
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

  return (
    <>
      <h1 className="pb-3 text-titular">Ajustes</h1>

      <div className="grid animate-rise gap-3">
        <section className="grid gap-1 rounded-radio border-(length:--borde-ancho) border-borde p-3">
          <p className="text-subtitulo break-words">{me?.store.name}</p>
          <p className="text-nota break-words text-tinta-suave">{me?.user.email ?? "Sesión iniciada"}</p>
          <p className="text-etiqueta">{isOwner ? "Dueño" : "Empleado"}</p>
        </section>

        <BocinaSettings />

        {isOwner && <StoreSettingsSection />}

        <ResetDemoSection />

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
