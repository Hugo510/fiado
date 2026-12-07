"use client";

import { Check, CircleAlert } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cx } from "@/lib/cx";

type Tone = "ok" | "error";
interface Toast {
  readonly id: number;
  readonly tone: Tone;
  readonly text: string;
}

const ToastContext = createContext<((text: string, tone?: Tone) => void) | null>(null);
const VISIBLE_MS = 3200;

/** Confirmaciones breves ("Fiado anotado"). Se anuncian a lectores de pantalla. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const show = useCallback((text: string, tone: Tone = "ok") => {
    const id = nextId.current++;
    setToasts((current) => [...current.slice(-2), { id, tone, text }]);
    window.setTimeout(
      () => setToasts((current) => current.filter((toast) => toast.id !== id)),
      VISIBLE_MS,
    );
  }, []);

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-24 z-40 grid justify-items-center gap-2 px-4"
      >
        {toasts.map((toast) => (
          <p
            key={toast.id}
            className={cx(
              "flex animate-rise items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold shadow-float",
              toast.tone === "ok" ? "bg-ink text-paper" : "bg-danger text-white",
            )}
          >
            {toast.tone === "ok" ? (
              <Check className="size-4" aria-hidden />
            ) : (
              <CircleAlert className="size-4" aria-hidden />
            )}
            {toast.text}
          </p>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): (text: string, tone?: Tone) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error("useToast necesita <ToastProvider>");
  return show;
}
