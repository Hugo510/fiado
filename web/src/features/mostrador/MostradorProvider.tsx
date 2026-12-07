"use client";

import { Check, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Money } from "@/components/ui/Money";
import { useSession } from "@/features/sesion/SessionProvider";
import { soundEnabled } from "@/lib/preferences";
import type { CounterEvent } from "@/lib/types";
import { playPaidChime } from "./chime";

const POLL_MS = 2500;
const NOTICE_MS = 7000;

interface Mostrador {
  /** Sube con cada pago: las pantallas lo usan para recargar lo que muestran. */
  readonly revision: number;
  /** Último pago avisado, para que la pantalla de cobro lo reconozca al instante. */
  readonly lastPaidChargeId: string | null;
}

const MostradorContext = createContext<Mostrador>({ revision: 0, lastPaidChargeId: null });

/**
 * Aviso en mostrador. Mientras hay sesión y la pestaña está visible, pregunta
 * cada 2.5 segundos por novedades y anuncia cada pago una sola vez.
 */
export function MostradorProvider({ children }: { children: ReactNode }) {
  const { status, api } = useSession();
  const [revision, setRevision] = useState(0);
  const [notices, setNotices] = useState<CounterEvent[]>([]);
  const [lastPaidChargeId, setLastPaidChargeId] = useState<string | null>(null);
  const cursor = useRef<string | null>(null);

  const dismiss = useCallback((eventCursor: string) => {
    setNotices((current) => current.filter((notice) => notice.cursor !== eventCursor));
  }, []);

  useEffect(() => {
    if (status !== "signedIn") {
      cursor.current = null;
      return;
    }
    let stopped = false;
    let timer: number | undefined;

    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible" && navigator.onLine) {
        try {
          const query = cursor.current ? `?since=${encodeURIComponent(cursor.current)}` : "";
          const news = await api<{ events: CounterEvent[]; cursor: string }>(`/api/events${query}`);
          if (stopped) return;
          cursor.current = news.cursor;
          const paid = news.events.filter((event) => event.type === "CHARGE_PAID");
          if (paid.length > 0) {
            setRevision((current) => current + 1);
            setLastPaidChargeId(paid[paid.length - 1].chargeId);
            setNotices((current) => [...current, ...paid].slice(-3));
            navigator.vibrate?.([120, 60, 180]);
            if (soundEnabled()) playPaidChime();
            paid.forEach((event) => window.setTimeout(() => dismiss(event.cursor), NOTICE_MS));
          }
        } catch {
          // Sin red o con la API caída: se reintenta en la siguiente vuelta.
        }
      }
      timer = window.setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [status, api, dismiss]);

  const value = useMemo(() => ({ revision, lastPaidChargeId }), [revision, lastPaidChargeId]);

  return (
    <MostradorContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="assertive"
        className="pt-safe pointer-events-none fixed inset-x-0 top-0 z-50 grid justify-items-center gap-2 px-3"
      >
        {notices.map((notice) => (
          <div
            key={notice.cursor}
            className="pointer-events-auto flex w-full max-w-md animate-drop items-center gap-3 rounded-3xl bg-ok p-3 pr-2 text-white shadow-float"
          >
            <span className="grid size-11 shrink-0 animate-pop place-items-center rounded-full bg-white/20">
              <Check className="size-6" strokeWidth={3} aria-hidden />
            </span>
            <p className="min-w-0 flex-1 leading-tight">
              <span className="block text-xs font-bold tracking-wide uppercase opacity-85">
                Pagado
              </span>
              <span className="block truncate font-semibold">
                {notice.customerName || "Un cliente"} pagó{" "}
                <Money cents={notice.amountCents} className="font-bold" />
              </span>
            </p>
            <button
              type="button"
              onClick={() => dismiss(notice.cursor)}
              aria-label="Cerrar aviso"
              className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </MostradorContext.Provider>
  );
}

export function useMostrador(): Mostrador {
  return useContext(MostradorContext);
}
