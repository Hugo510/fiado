import type { ReactNode } from "react";
import { ApiError, OfflineError } from "@/lib/api";
import { goBack } from "@/lib/back";
import { BotonSecundario } from "./botones";

/** Mensaje apto para mostrarse a partir de cualquier error. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Algo salió mal. Intenta de nuevo.";
}

/** Error dentro de un formulario u hoja: en tinta sobre amarillo tenue, nunca en paprika. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="animate-fade rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
    >
      {errorMessage(error)}
    </p>
  );
}

/** Pantalla o sección que no pudo cargar, con la forma de reintentar. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const offline = error instanceof OfflineError;
  // Lo que no existe no va a aparecer por reintentar: se ofrece volver.
  const missing = error instanceof ApiError && error.status === 404;
  return (
    <div className="grid animate-fade gap-3 py-5">
      <p className="text-subtitulo">{offline ? "Sin conexión" : "No pudimos cargar esto"}</p>
      <p className="text-tinta-suave">
        {/* El título ya dice que no hay conexión: abajo va solo qué hacer. */}
        {offline ? "Vuelve a intentarlo cuando tengas internet." : errorMessage(error)}
      </p>
      {missing ? (
        <BotonSecundario onClick={() => goBack("/")}>Volver</BotonSecundario>
      ) : (
        <BotonSecundario onClick={onRetry}>Reintentar</BotonSecundario>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid animate-rise gap-2 py-5">
      <p className="text-subtitulo">{title}</p>
      {children && <p className="text-tinta-suave">{children}</p>}
    </div>
  );
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" className="grid animate-pulse gap-2">
      <span className="sr-only">Cargando…</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          aria-hidden
          className="h-fila rounded-radio border-(length:--borde-ancho) border-borde bg-fondo-hundido"
        />
      ))}
    </div>
  );
}
