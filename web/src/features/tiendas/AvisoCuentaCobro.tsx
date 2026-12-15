"use client";

import { Clock, TriangleAlert } from "lucide-react";
import { TRAZO } from "@/components/ui/botones";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";

/**
 * Aviso de una tienda dada de alta cuya cuenta para cobrar todavía no está
 * activa: puede fiar, pero no cobrar. El estado lo actualiza el servidor (un
 * proceso programado le pregunta a pey); aquí solo se lee lo que dice `/api/me`.
 */
export function AvisoCuentaCobro({ className }: { className?: string }) {
  const { me } = useSession();
  const account = me?.store.bankAccount;
  if (!account || account.canCollect) return null;

  const failed = account.status === "ERROR";
  const Icon = failed ? TriangleAlert : Clock;
  return (
    <section
      role="status"
      aria-label="Estado de tu cuenta para cobrar"
      className={cx(
        "flex animate-rise items-start gap-3 rounded-radio px-3 py-3",
        failed ? "bg-paprika-tenue" : "bg-amarillo-tenue",
        className,
      )}
    >
      <Icon className="mt-0.5 size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
      <p className="min-w-0 text-etiqueta text-tinta">
        {failed ? (
          <>
            Tu cuenta terminación {account.clabeLast4} no se pudo activar. Puedes seguir anotando
            fiado; para cobrar, avisa a quien administra Fiado.
          </>
        ) : (
          <>
            Tu cuenta terminación {account.clabeLast4} aún no está activa. {account.notice}{" "}
            Mientras tanto puedes anotar fiado, pero todavía no cobrar.
          </>
        )}
      </p>
    </section>
  );
}
