"use client";

import { ArrowLeft } from "lucide-react";
import { goBack } from "@/lib/back";
import { CLASE_ENLACE, TRAZO } from "./botones";

/** «Volver» para páginas que abre cualquiera: regresa a donde estaba la persona. */
export function BotonVolver({ fallback }: { fallback: string }) {
  return (
    <button type="button" onClick={() => goBack(fallback)} className={CLASE_ENLACE}>
      <ArrowLeft className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
      Volver
    </button>
  );
}
