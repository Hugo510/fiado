import { NotebookPen } from "lucide-react";
import type { ReactNode } from "react";

/** Marco de las páginas que no piden sesión: privacidad y regreso de un pago. */
export function PublicPage({ children }: { children: ReactNode }) {
  return (
    <main className="pt-safe pb-safe mx-auto min-h-dvh w-full max-w-xl px-5">
      <p className="flex items-center gap-2 py-4 font-display text-xl font-semibold">
        <span className="grid size-9 place-items-center rounded-xl bg-brand text-on-brand">
          <NotebookPen className="size-5" aria-hidden />
        </span>
        Fiado
      </p>
      {children}
    </main>
  );
}
