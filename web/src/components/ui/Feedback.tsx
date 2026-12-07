import { CircleAlert, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { OfflineError } from "@/lib/api";
import { Button } from "./Button";

/** Mensaje apto para mostrarse a partir de cualquier error. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Algo salió mal. Intenta de nuevo.";
}

/** Aviso de error dentro de un formulario u hoja. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="flex animate-fade items-start gap-2 rounded-2xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      {errorMessage(error)}
    </p>
  );
}

/** Pantalla o sección que no pudo cargar, con la forma de reintentar. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const offline = error instanceof OfflineError;
  return (
    <div className="grid animate-fade justify-items-center gap-3 px-6 py-12 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-surface-2 text-muted">
        {offline ? <WifiOff className="size-6" aria-hidden /> : <CircleAlert className="size-6" aria-hidden />}
      </span>
      <p className="font-semibold">{offline ? "Sin conexión" : "No pudimos cargar esto"}</p>
      <p className="max-w-xs text-sm text-muted">{errorMessage(error)}</p>
      <Button variant="secondary" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid animate-rise justify-items-center gap-3 px-6 py-14 text-center">
      <span className="grid size-16 place-items-center rounded-3xl bg-brand-soft text-brand-strong">
        {icon}
      </span>
      <p className="font-display text-xl font-semibold">{title}</p>
      {children && <p className="max-w-xs text-sm text-muted">{children}</p>}
      {action}
    </div>
  );
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="grid gap-3" aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-3xl bg-surface p-4">
          <div className="skeleton size-12" />
          <div className="grid flex-1 gap-2">
            <div className="skeleton h-4 w-2/3" />
            <div className="skeleton h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
