"use client";

import { Check, TriangleAlert, Volume2, VolumeX, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Splash } from "@/components/AppShell";
import { Logo } from "@/components/Logo";
import { CLASE_CUADRADO, TRAZO } from "@/components/ui/botones";
import { Money } from "@/components/ui/Money";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { counterList, HELD_EVENT_TYPE, spokenName, startOfDayCursor } from "@/lib/bocina";
import { cx } from "@/lib/cx";
import { clockTime } from "@/lib/time";
import type { CounterEvent, CounterNews } from "@/lib/types";
import { useResource } from "@/lib/useResource";
import { ActivarBocina } from "./ActivarBocina";
import { BOCINA_ON, BOCINA_PAUSED, useBocina } from "./useBocina";
import { useWakeLock } from "./useWakeLock";

/**
 * Modo mostrador: una pantalla sin navegación para dejar el teléfono parado
 * junto a la caja. El último pago en grande, los cinco anteriores y el estado
 * de la bocina. No enseña saldos, totales ni notas en duda: la ve cualquiera.
 */
export function CounterModeScreen() {
  const { status } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (status === "signedOut") router.replace("/entrar/");
    else if (status === "noStore") router.replace("/registro/");
  }, [status, router]);
  if (status !== "signedIn") return <Splash />;
  return <CounterMode />;
}

function what(event: CounterEvent): string {
  if (event.type === HELD_EVENT_TYPE) return "Pago por revisar";
  const who = spokenName(event.customerName) || "Un cliente";
  return `${who} ${event.partial ? "abonó" : "pagó"}`;
}

function CounterMode() {
  const { api } = useSession();
  const { feed, connected } = useMostrador();
  const bocina = useBocina();
  const wakeLock = useWakeLock();
  // Los de hoy se piden una vez, con el mismo `since` de siempre; se muestran sin leerse.
  // Al volver la conexión se piden otra vez, por si llegó algo mientras tanto.
  const today = useResource(
    "counter-mode",
    async () => {
      // «Hoy» empieza según la hora del servidor, igual que la edad de cada aviso.
      const { now } = await api<CounterNews>("/api/events");
      const today = startOfDayCursor(now ? new Date(now * 1000) : new Date());
      return api<CounterNews>(`/api/events?since=${encodeURIComponent(today)}`);
    },
    connected ? 1 : 0,
  );
  const [last, ...previous] = counterList(today.data?.events ?? [], feed);

  return (
    // Acostado junto a la caja: la bocina en un renglón y dos columnas, el último pago y los anteriores.
    <main className="mx-auto flex min-h-pantalla w-full max-w-2xl flex-col gap-4 px-5 pt-safe pb-[calc(env(safe-area-inset-bottom)+var(--espacio-5))] apaisado:grid apaisado:max-w-none apaisado:grid-cols-2 apaisado:content-start apaisado:gap-x-6 apaisado:gap-y-2 apaisado:px-[max(var(--espacio-5),env(safe-area-inset-left))]">
      <header className="flex min-h-toque items-center justify-between gap-3 pt-2 apaisado:col-span-2">
        <Logo className="h-7 shrink-0" />
        <h1 className="sr-only">Modo mostrador</h1>
        <Link href="/" aria-label="Salir del modo mostrador" className={CLASE_CUADRADO}>
          <X className="size-5" strokeWidth={3.2} aria-hidden />
        </Link>
      </header>

      <div className="grid gap-2 apaisado:col-span-2 apaisado:flex apaisado:items-center">
        <p
          role="status"
          className={cx(
            "flex min-h-toque items-center gap-3 rounded-radio px-3 py-2 text-etiqueta apaisado:min-h-10 apaisado:flex-1 apaisado:py-1",
            bocina.active
              ? "bg-verde-tenue text-tinta"
              : "border-(length:--borde-ancho) border-tinta bg-amarillo-tenue text-tinta",
          )}
        >
          {bocina.active ? (
            <Volume2 className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
          ) : (
            <VolumeX className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
          )}
          <span className="min-w-0 flex-1">
            {bocina.active ? BOCINA_ON : BOCINA_PAUSED}
            {bocina.pausedBecause && (
              <span className="block text-nota font-bold">{bocina.pausedBecause}</span>
            )}
          </span>
        </p>
        <ActivarBocina className="apaisado:min-h-10 apaisado:w-auto" />
      </div>

      <section
        aria-labelledby="ultimo-pago"
        className="grid flex-1 content-center gap-2 py-4 text-center apaisado:content-start apaisado:gap-1 apaisado:py-1"
      >
        <h2 id="ultimo-pago" className="text-etiqueta text-tinta-suave">
          Último pago
        </h2>
        {last ? (
          <div key={last.cursor} className="grid animate-rise justify-items-center gap-2">
            <span
              aria-hidden
              className={cx(
                "grid size-14 place-items-center rounded-total apaisado:size-10",
                last.type === HELD_EVENT_TYPE ? "bg-amarillo-tenue text-tinta" : "bg-verde text-sobre-paprika",
              )}
            >
              {last.type === HELD_EVENT_TYPE ? (
                <TriangleAlert className="size-7" strokeWidth={3} />
              ) : (
                <Check className="size-8" strokeWidth={4} />
              )}
            </span>
            <p className="text-titular break-words">{what(last)}</p>
            {last.amountCents > 0 && <Money size="xl" cents={last.amountCents} />}
            <p className="text-nota text-tinta-suave">
              {clockTime(last.createdAt)}
              {last.demo && " · Pago de demostración"}
              {last.type === HELD_EVENT_TYPE && " · No bajó ninguna nota"}
            </p>
          </div>
        ) : (
          <p className="text-subtitulo text-tinta-suave">
            {today.loading ? "Buscando los pagos de hoy…" : "Hoy todavía no llega ningún pago."}
          </p>
        )}
      </section>

      <section aria-labelledby="anteriores" className="grid gap-2 apaisado:content-start">
        <h2 id="anteriores" className="text-etiqueta text-tinta">
          Los anteriores
        </h2>
        {previous.length === 0 ? (
          <p className="text-tinta-suave">Aquí aparecerán los pagos anteriores de hoy.</p>
        ) : (
          <ul className="divide-y-(length:--borde-ancho) divide-borde rounded-radio border-(length:--borde-ancho) border-borde">
            {previous.map((event) => (
              <li key={event.cursor} className="flex flex-wrap items-center gap-x-3 p-3">
                <span className="grid min-w-32 flex-1">
                  <span className="text-nombre break-words">{what(event)}</span>
                  <span className="text-nota text-tinta-suave">
                    {clockTime(event.createdAt)}
                    {event.demo && " · Pago de demostración"}
                  </span>
                </span>
                {event.amountCents > 0 && <Money cents={event.amountCents} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-center text-nota text-tinta-suave apaisado:col-span-2">
        {wakeLock === "held"
          ? "La pantalla se queda encendida mientras esta vista esté abierta."
          : wakeLock === "unsupported"
            ? "Este navegador no puede mantener la pantalla encendida: revisa el bloqueo automático del teléfono."
            : "La pantalla puede apagarse sola. Toca la pantalla para mantenerla encendida."}
      </p>
    </main>
  );
}
