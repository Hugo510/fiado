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
import { Check, CircleQuestionMark, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Money } from "@/components/ui/Money";
import { useSession } from "@/features/sesion/SessionProvider";
import {
  HELD_EVENT_TYPE,
  newestCursor,
  PAID_EVENT_TYPES as PAID_EVENTS,
  paymentPhrase,
  rememberPaid,
  sinceWithOverlap,
  toAnnounce,
} from "@/lib/bocina";
import { cx } from "@/lib/cx";
import { disputeNoticeText } from "@/lib/disputes";
import { formatCents } from "@/lib/money";
import {
  announcedCursors,
  bocinaMode,
  saveAnnouncedCursors,
  sayNameEnabled,
} from "@/lib/preferences";
import type { CounterEvent, CounterNews } from "@/lib/types";
import { playHeldTone, playPaidChime } from "./chime";
import { speakInOrder } from "./voz";

const POLL_MS = 2500;
/** Avisos ya recibidos en esta sesión: la consulta se traslapa y no deben repetirse. */
const SEEN_SIZE = 300;
/** Cuántos avisos recientes guarda la sesión para el modo mostrador. */
const FEED_SIZE = 12;
/** Un cliente puso una nota en duda desde su celular. No es un pago: no suena. */
const DISPUTED_EVENT = "DEBT_DISPUTED";
const NOTICE_MS = 7000;
/** La duda pide leerla con calma: su aviso dura más. */
const DISPUTE_NOTICE_MS = 12000;
/** El modo mostrador lo puede ver cualquiera: ahí no salen avisos encima. */
const COUNTER_MODE_PATH = "/mostrador";

/**
 * La bocina. Dice los pagos nuevos en fila, cada uno una sola vez en este
 * dispositivo; en campanita suena una vez por tanda. Sin voz en español, o si
 * la voz falla, cae a la campanita.
 */
function announce(events: readonly CounterEvent[]): void {
  if (events.length === 0) return;
  const mode = bocinaMode();
  if (mode === "silence") return;
  if (mode === "voice") {
    const sayName = sayNameEnabled();
    const phrases = events.flatMap((event) => {
      try {
        return [paymentPhrase(event, sayName)];
      } catch {
        return []; // Un monto que no se puede decir no se dice a medias: queda en pantalla.
      }
    });
    if (phrases.length > 0 && speakInOrder(phrases)) return;
  }
  playPaidChime();
}

/** Pantallas con pestañas abajo: ahí el aviso se acomoda encima de la barra. */
const TAB_PATHS: ReadonlySet<string> = new Set(["/", "/tablero", "/corte", "/cuenta"]);

/** La pantalla abierta es el cobro o el comprobante de ese mismo pago. */
function alreadyOnScreen(notice: CounterEvent, pathname: string): boolean {
  if (typeof window === "undefined") return false;
  const id = new URLSearchParams(window.location.search).get("id");
  if (!id) return false;
  // Al pasar del cobro a su comprobante, la ruta cambia antes que la dirección:
  // por un momento el id sigue siendo el del cobro. Vale cualquiera de los dos.
  if (pathname.startsWith("/cobro") || pathname.startsWith("/comprobante")) {
    return id === notice.chargeId || id === notice.receiptId;
  }
  return false;
}

interface Mostrador {
  /** Sube con cada pago o nota en duda: las pantallas lo usan para recargar lo que muestran. */
  readonly revision: number;
  /** Último pago avisado, para que la pantalla de cobro lo reconozca al instante. */
  readonly lastPaidChargeId: string | null;
  /** Pagos y casos por revisar que llegaron en esta sesión, del más viejo al más nuevo. */
  readonly feed: readonly CounterEvent[];
  /** La última consulta de novedades salió bien: la bocina está escuchando. */
  readonly connected: boolean;
}

const MostradorContext = createContext<Mostrador>({
  revision: 0,
  lastPaidChargeId: null,
  feed: [],
  connected: false,
});

/**
 * Aviso en mostrador. Mientras hay sesión y la pestaña está visible, pregunta
 * cada 2.5 segundos por novedades y anuncia cada pago una sola vez.
 */
export function MostradorProvider({ children }: { children: ReactNode }) {
  const { status, api } = useSession();
  const [revision, setRevision] = useState(0);
  const [notices, setNotices] = useState<CounterEvent[]>([]);
  const [lastPaidChargeId, setLastPaidChargeId] = useState<string | null>(null);
  const [feed, setFeed] = useState<CounterEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const cursor = useRef<string | null>(null);
  const seen = useRef<string[]>([]);
  /** Desde cuándo escucha esta sesión: el traslape nunca trae avisos anteriores. */
  const floor = useRef<string | null>(null);

  const dismiss = useCallback((eventCursor: string) => {
    setNotices((current) => current.filter((notice) => notice.cursor !== eventCursor));
  }, []);

  useEffect(() => {
    if (status !== "signedIn") {
      cursor.current = null;
      seen.current = [];
      floor.current = null;
      return;
    }
    let stopped = false;
    let timer: number | undefined;

    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible" && navigator.onLine) {
        try {
          // Se pide con unos segundos de traslape: un aviso guardado en el mismo
          // segundo que el último visto puede ordenar antes que él.
          const query = cursor.current
            ? `?since=${encodeURIComponent(sinceWithOverlap(cursor.current))}`
            : "";
          const news = await api<CounterNews>(`/api/events${query}`);
          if (stopped) return;
          floor.current ??= news.cursor;
          const start = floor.current;
          const events = news.events.filter(
            (event) => event.cursor >= start && !seen.current.includes(event.cursor),
          );
          seen.current = [...seen.current, ...events.map((event) => event.cursor)].slice(-SEEN_SIZE);
          // El cursor es de este dispositivo y nunca retrocede.
          cursor.current = newestCursor(cursor.current ?? news.cursor, events);
          setConnected(true);
          const paid = events.filter((event) => PAID_EVENTS.has(event.type));
          const held = events.filter((event) => event.type === HELD_EVENT_TYPE);
          const disputed = events.filter((event) => event.type === DISPUTED_EVENT);
          if (disputed.length > 0) {
            setNotices((current) => [...current, ...disputed].slice(-3));
            navigator.vibrate?.(200);
            disputed.forEach((event) =>
              window.setTimeout(() => dismiss(event.cursor), DISPUTE_NOTICE_MS),
            );
          }
          if (held.length > 0) {
            // Suena distinto a un pago y no se lee en voz alta.
            setNotices((current) => [...current, ...held].slice(-3));
            if (bocinaMode() !== "silence") playHeldTone();
            held.forEach((event) => window.setTimeout(() => dismiss(event.cursor), DISPUTE_NOTICE_MS));
          }
          if (paid.length > 0 || held.length > 0) {
            setFeed((current) => [...current, ...paid, ...held].slice(-FEED_SIZE));
          }
          if (paid.length + disputed.length + held.length > 0) {
            setRevision((current) => current + 1);
          }
          if (paid.length > 0) {
            const settled = paid.filter((event) => event.type === "CHARGE_PAID");
            if (settled.length > 0) setLastPaidChargeId(settled[settled.length - 1].chargeId);
            setNotices((current) => [...current, ...paid].slice(-3));
            navigator.vibrate?.([120, 60, 180]);
            // La edad se mide contra la hora del servidor; lo viejo se muestra sin leerse.
            const already = announcedCursors();
            const serverNow = news.now ?? Math.floor(Date.now() / 1000);
            const fresh = toAnnounce(paid, serverNow, new Set(already));
            saveAnnouncedCursors(rememberPaid(already, paid));
            announce(fresh);
            paid.forEach((event) => window.setTimeout(() => dismiss(event.cursor), NOTICE_MS));
          }
        } catch {
          // Sin red o con la API caída: se reintenta en la siguiente vuelta.
          if (!stopped) setConnected(false);
        }
      } else if (!navigator.onLine) {
        setConnected(false);
      }
      timer = window.setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [status, api, dismiss]);

  const value = useMemo(
    () => ({ revision, lastPaidChargeId, feed, connected: status === "signedIn" && connected }),
    [revision, lastPaidChargeId, feed, connected, status],
  );

  const pathname = usePathname();
  const route = pathname.replace(/\/$/, "") || "/";
  const withTabs = TAB_PATHS.has(route);
  // Si la pantalla abierta ya es el cobro o el comprobante de ese pago, ella misma lo dice.
  // En el modo mostrador no sale ningún aviso encima: los pagos ya están en su lista.
  const visible =
    route === COUNTER_MODE_PATH
      ? []
      : notices.filter((notice) => !alreadyOnScreen(notice, pathname));

  return (
    <MostradorContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="assertive"
        className={cx(
          // Abajo, sobre la barra de pestañas: nunca tapa el encabezado ni el total.
          "pointer-events-none fixed inset-x-0 z-50 grid justify-items-center gap-2 px-5",
          "lateral:left-(--ancho-lateral) lateral:bottom-[calc(var(--espacio-5)+var(--alto-accion))]",
          withTabs
            ? "bottom-[calc(var(--alto-barra)+var(--alto-accion)+env(safe-area-inset-bottom)+var(--espacio-3))]"
            : "bottom-[calc(env(safe-area-inset-bottom)+var(--espacio-5))]",
        )}
      >
        {visible.map((notice) => {
          if (notice.type === DISPUTED_EVENT) {
            return <DisputeNotice key={notice.cursor} notice={notice} dismiss={dismiss} />;
          }
          if (notice.type === HELD_EVENT_TYPE) {
            return <HeldNotice key={notice.cursor} notice={notice} dismiss={dismiss} />;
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

/** Aviso de un pago que quedó «Por revisar»: en tinta sobre amarillo, nunca como pagado. */
function HeldNotice({
  notice,
  dismiss,
}: {
  notice: CounterEvent;
  dismiss: (cursor: string) => void;
}) {
  const { isOwner } = useSession();
  const text = (
    <>
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-radio-sm bg-fondo text-tinta"
      >
        <TriangleAlert className="size-5" strokeWidth={3} />
      </span>
      <span className="grid min-w-0 flex-1 py-2">
        <span className="text-nombre font-black break-words">
          {notice.amountCents > 0
            ? `Llegó un pago de ${formatCents(notice.amountCents)} que hay que revisar`
            : "Llegó un aviso de pago que hay que revisar"}
        </span>
        <span className="text-nota font-extrabold break-words">
          {isOwner ? "No bajó ninguna nota · Ver en Por revisar" : "No bajó ninguna nota · Avisa a la dueña"}
        </span>
      </span>
    </>
  );
  return (
    <div className="pointer-events-auto flex w-full max-w-md animate-rise items-stretch rounded-radio border-(length:--borde-ancho) border-tinta bg-amarillo-tenue text-tinta">
      {isOwner ? (
        <Link
          href="/excepciones/"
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
