"use client";

import { Check } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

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
        className="pointer-events-none fixed inset-x-0 top-16 z-40 grid justify-items-center gap-2 px-5"
      >
        {toasts.map((toast) => (
          <p
            key={toast.id}
            className="flex animate-rise items-center gap-2 rounded-radio border-(length:--borde-ancho) border-tinta bg-fondo px-4 py-2 text-etiqueta text-tinta"
          >
            {toast.tone === "ok" && (
              <Check className="size-4 shrink-0 text-verde" strokeWidth={4} aria-hidden />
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
