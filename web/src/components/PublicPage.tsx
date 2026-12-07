import type { ReactNode } from "react";
import { Logo } from "@/components/Logo";

/** Marco de las páginas que no piden sesión: privacidad y regreso de un pago. */
export function PublicPage({ children }: { children: ReactNode }) {
  return (
    <main className="pt-safe pb-safe mx-auto min-h-dvh w-full max-w-xl px-4">
      <p className="flex min-h-toque items-center py-2">
        <Logo className="h-7" />
      </p>
      {children}
    </main>
  );
}
