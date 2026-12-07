"use client";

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
import Link from "next/link";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { useSession } from "@/features/sesion/SessionProvider";
import { soundEnabled } from "@/lib/preferences";
import type { CounterEvent } from "@/lib/types";
import { playPaidChime } from "./chime";

const POLL_MS = 2500;
/** Un pago que saldó su cobro, o uno tardío o adicional que bajó notas del cliente. */
const PAID_EVENTS: ReadonlySet<string> = new Set(["CHARGE_PAID", "LATE_PAYMENT_APPLIED"]);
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
          const paid = news.events.filter((event) => PAID_EVENTS.has(event.type));
          if (paid.length > 0) {
            setRevision((current) => current + 1);
            const settled = paid.filter((event) => event.type === "CHARGE_PAID");
            if (settled.length > 0) setLastPaidChargeId(settled[settled.length - 1].chargeId);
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
        className="pt-safe pointer-events-none fixed inset-x-0 top-0 z-50 grid justify-items-center gap-2 px-5"
      >
        {notices.map((notice) => (
          <div
            key={notice.cursor}
            className="pointer-events-auto flex w-full max-w-md animate-drop items-center gap-3 rounded-radio border-(length:--borde-ancho) border-verde bg-fondo pl-3 text-tinta"
          >
            <p className="grid min-w-0 flex-1 justify-items-start gap-1 py-2">
              <PastillaEstado tono="corriente">Pagado</PastillaEstado>
              <span className="break-words">
                {notice.customerName || "Un cliente"} pagó{" "}
                <Money cents={notice.amountCents} className="text-cuerpo font-black" />
                {notice.origin === "CUSTOMER" && " desde su celular"}
                {notice.origin === "PAYDAY" && " en su día de pago"}
                {notice.type === "LATE_PAYMENT_APPLIED" && " con un cobro que ya no estaba vigente"}
              </span>
              {notice.receiptId && (
                <Link
                  href={`/comprobante/?id=${encodeURIComponent(notice.receiptId)}`}
                  onClick={() => dismiss(notice.cursor)}
                  className="text-etiqueta text-paprika underline underline-offset-4"
                >
                  Ver comprobante
                </Link>
              )}
            </p>
            <button
              type="button"
              onClick={() => dismiss(notice.cursor)}
              className="min-h-toque shrink-0 px-3 text-etiqueta text-paprika"
            >
              Cerrar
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
