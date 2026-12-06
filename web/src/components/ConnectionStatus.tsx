"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useOnline } from "@/lib/online";

type ApiState = "checking" | "ok" | "down";

const LABELS: Record<ApiState, string> = {
  checking: "Comprobando…",
  ok: "Disponible",
  down: "No responde",
};

/** Estado de la conexión y de la API. Provisional hasta las pantallas del hito 3. */
export function ConnectionStatus() {
  const online = useOnline();
  const [api, setApi] = useState<ApiState>("checking");

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    apiFetch<{ status: string }>("/health")
      .then((health) => !cancelled && setApi(health.status === "ok" ? "ok" : "down"))
      .catch(() => !cancelled && setApi("down"));
    return () => {
      cancelled = true;
    };
  }, [online]);

  const apiState: ApiState = online ? api : "down";

  return (
    <dl className="status-list">
      <div className="status-row">
        <dt>Conexión</dt>
        <dd data-state={online ? "ok" : "down"}>{online ? "En línea" : "Sin conexión"}</dd>
      </div>
      <div className="status-row">
        <dt>Servicio de Fiado</dt>
        <dd data-state={apiState}>{online ? LABELS[api] : "Sin conexión"}</dd>
      </div>
    </dl>
  );
}
