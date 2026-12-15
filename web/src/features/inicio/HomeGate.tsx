"use client";

import { useEffect, useState } from "react";
import { Splash } from "@/components/AppShell";
import { CustomersScreen } from "@/features/clientes/CustomersScreen";
import { LandingScreen } from "@/features/inicio/LandingScreen";
import { useSession } from "@/features/sesion/SessionProvider";
import { loadConfig } from "@/lib/config";

interface Flags {
  readonly publicLanding: boolean;
  readonly selfServiceStores: boolean;
}

/**
 * «/» tiene dos caras. Con sesión es la libreta, como siempre. Sin sesión es la
 * página de inicio pública, salvo que el despliegue la apague (`publicLanding`
 * en /config.json): entonces la libreta manda a Entrar, igual que antes.
 */
export function HomeGate() {
  const { status } = useSession();
  const [flags, setFlags] = useState<Flags | null>(null);

  useEffect(() => {
    let alive = true;
    loadConfig()
      .then((config) => {
        if (!alive) return;
        setFlags({
          publicLanding: config.publicLanding === true,
          selfServiceStores: config.selfServiceStores === true,
        });
      })
      // Sin configuración no hay página pública: la libreta decide qué mostrar.
      .catch(() => alive && setFlags({ publicLanding: false, selfServiceStores: false }));
    return () => {
      alive = false;
    };
  }, []);

  if (status === "signedOut") {
    // Hasta saber si la página pública está encendida no se manda a nadie a Entrar.
    if (!flags) return <Splash />;
    if (flags.publicLanding) return <LandingScreen canRegister={flags.selfServiceStores} />;
  }
  return <CustomersScreen />;
}
