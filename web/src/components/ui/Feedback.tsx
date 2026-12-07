import type { ReactNode } from "react";
import { OfflineError } from "@/lib/api";
import { Button } from "./Button";

/** Mensaje apto para mostrarse a partir de cualquier error. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Algo salió mal. Intenta de nuevo.";
}

/** Error dentro de un formulario u hoja: en tinta y negritas, sin fondo de color. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="animate-fade text-etiqueta text-tinta">
      {errorMessage(error)}
    </p>
  );
}

/** Pantalla o sección que no pudo cargar, con la forma de reintentar. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const offline = error instanceof OfflineError;
  return (
    <div className="grid animate-fade justify-items-center gap-4 px-6 py-6 text-center">
      <p className="text-subtitulo">{offline ? "Sin conexión" : "No pudimos cargar esto"}</p>
      <p className="max-w-xs text-tinta">{errorMessage(error)}</p>
      <Button variant="secondary" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid animate-rise gap-2 py-6">
      <p className="text-subtitulo">{title}</p>
      {children && <p className="text-tinta-suave">{children}</p>}
    </div>
  );
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="grid animate-pulse gap-2" aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-18 rounded-radio border border-renglon bg-superficie" />
      ))}
    </div>
  );
}
