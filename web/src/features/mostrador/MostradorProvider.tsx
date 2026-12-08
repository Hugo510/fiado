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
import { Check, CircleQuestionMark, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Money } from "@/components/ui/Money";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import { disputeNoticeText } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import { soundEnabled } from "@/lib/preferences";
import type { CounterEvent } from "@/lib/types";
import { playPaidChime } from "./chime";

const POLL_MS = 2500;
/** Un pago que saldó su cobro, o uno tardío o adicional que bajó notas del cliente. */
const PAID_EVENTS: ReadonlySet<string> = new Set(["CHARGE_PAID", "LATE_PAYMENT_APPLIED"]);
/** Un cliente puso una nota en duda desde su celular. No es un pago: no suena. */
const DISPUTED_EVENT = "DEBT_DISPUTED";
const NOTICE_MS = 7000;
/** La duda pide leerla con calma: su aviso dura más. */
const DISPUTE_NOTICE_MS = 12000;
/** Pantallas con pestañas abajo: ahí el aviso se acomoda encima de la barra. */
const TAB_PATHS: ReadonlySet<string> = new Set(["/", "/tablero", "/corte", "/cuenta"]);

/** La pantalla abierta es el cobro o el comprobante de ese mismo pago. */
function alreadyOnScreen(notice: CounterEvent, pathname: string): boolean {
  if (typeof window === "undefined") return false;
  const id = new URLSearchParams(window.location.search).get("id");
  if (!id) return false;
  if (pathname.startsWith("/cobro")) return id === notice.chargeId;
  if (pathname.startsWith("/comprobante")) return id === notice.receiptId;
  return false;
}

interface Mostrador {
  /** Sube con cada pago o nota en duda: las pantallas lo usan para recargar lo que muestran. */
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
          const disputed = news.events.filter((event) => event.type === DISPUTED_EVENT);
          if (disputed.length > 0) {
            setNotices((current) => [...current, ...disputed].slice(-3));
            navigator.vibrate?.(200);
            disputed.forEach((event) =>
              window.setTimeout(() => dismiss(event.cursor), DISPUTE_NOTICE_MS),
            );
          }
          if (paid.length > 0 || disputed.length > 0) setRevision((current) => current + 1);
          if (paid.length > 0) {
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

  const pathname = usePathname();
  const withTabs = TAB_PATHS.has(pathname.replace(/\/$/, "") || "/");
  // Si la pantalla abierta ya es el cobro o el comprobante de ese pago, ella misma lo dice.
  const visible = notices.filter((notice) => !alreadyOnScreen(notice, pathname));

  return (
    <MostradorContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="assertive"
        className={cx(
          // Abajo, sobre la barra de pestañas: nunca tapa el encabezado ni el total.
          "pointer-events-none fixed inset-x-0 z-50 grid justify-items-center gap-2 px-5",
          "lateral:left-(--ancho-lateral) lateral:bottom-5",
          withTabs
            ? "bottom-[calc(var(--alto-barra)+env(safe-area-inset-bottom)+var(--espacio-3))]"
            : "bottom-[calc(env(safe-area-inset-bottom)+var(--espacio-5))]",
        )}
      >
        {visible.map((notice) => {
          if (notice.type === DISPUTED_EVENT) {
            return <DisputeNotice key={notice.cursor} notice={notice} dismiss={dismiss} />;
          }
          const detail = [
            notice.origin === "CUSTOMER" && "Desde su celular",
            notice.origin === "PAYDAY" && "En su día de pago",
            notice.type === "LATE_PAYMENT_APPLIED" && "Con un cobro que ya no estaba vigente",
            notice.receiptId && "Ver comprobante",
          ].filter(Boolean);
          const text = (
            <>
              <span
                aria-hidden
                className="grid size-9 shrink-0 place-items-center rounded-radio-sm bg-fondo text-verde"
              >
                <Check className="size-5" strokeWidth={4} />
              </span>
              <span className="grid min-w-0 flex-1 py-2">
                <span className="text-nombre font-black break-words">
                  {notice.customerName || "Un cliente"} pagó <Money cents={notice.amountCents} />
                </span>
                {detail.length > 0 && (
                  <span className="text-nota font-extrabold break-words">{detail.join(" · ")}</span>
                )}
              </span>
            </>
          );
          return (
            <div
              key={notice.cursor}
              className="pointer-events-auto flex w-full max-w-md animate-rise items-stretch rounded-radio bg-verde text-sobre-paprika relieve relieve-verde"
            >
              {notice.receiptId ? (
                <Link
                  href={`/comprobante/?id=${encodeURIComponent(notice.receiptId)}`}
                  onClick={() => dismiss(notice.cursor)}
                  className="flex min-h-toque min-w-0 flex-1 items-center gap-3 rounded-radio pl-3"
                >
                  {text}
                </Link>
              ) : (
                <p className="flex min-h-toque min-w-0 flex-1 items-center gap-3 pl-3">{text}</p>
              )}
              <button
                type="button"
                aria-label="Cerrar el aviso"
                onClick={() => dismiss(notice.cursor)}
                className="grid min-h-toque w-12 shrink-0 place-items-center rounded-radio"
              >
                <X className="size-5" strokeWidth={3.2} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </MostradorContext.Provider>
  );
}

/** Aviso de una nota en duda: amarillo y sin palomita, para que no se lea como pago. */
function DisputeNotice({
  notice,
  dismiss,
}: {
  notice: CounterEvent;
  dismiss: (cursor: string) => void;
}) {
  const text = (
    <>
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-radio-sm bg-fondo text-tinta"
      >
        <CircleQuestionMark className="size-5" strokeWidth={3} />
      </span>
      <span className="grid min-w-0 flex-1 py-2">
        <span className="text-nombre font-black break-words">
          {disputeNoticeText(notice.customerName, formatCents(notice.amountCents))}
        </span>
        <span className="text-nota font-extrabold break-words">
          {notice.customerId ? "Nota en duda · Ver su cuenta" : "Nota en duda"}
        </span>
      </span>
    </>
  );
  return (
    <div className="pointer-events-auto flex w-full max-w-md animate-rise items-stretch rounded-radio border-(length:--borde-ancho) border-tinta bg-amarillo-tenue text-tinta">
      {notice.customerId ? (
        <Link
          href={`/cliente/?id=${encodeURIComponent(notice.customerId)}`}
          onClick={() => dismiss(notice.cursor)}
          className="flex min-h-toque min-w-0 flex-1 items-center gap-3 rounded-radio pl-3"
        >
          {text}
        </Link>
      ) : (
        <p className="flex min-h-toque min-w-0 flex-1 items-center gap-3 pl-3">{text}</p>
      )}
      <button
        type="button"
        aria-label="Cerrar el aviso"
        onClick={() => dismiss(notice.cursor)}
        className="grid min-h-toque w-12 shrink-0 place-items-center rounded-radio"
      >
        <X className="size-5" strokeWidth={3.2} aria-hidden />
      </button>
    </div>
  );
}

export function useMostrador(): Mostrador {
  return useContext(MostradorContext);
}
