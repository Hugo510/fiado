"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface Resource<T> {
  readonly data: T | undefined;
  readonly error: Error | undefined;
  /** Primera carga: todavía no hay datos que mostrar. */
  readonly loading: boolean;
  /** Vuelve a pedir los datos sin borrar los que ya se ven. */
  reload(): Promise<void>;
}

/**
 * Carga datos de la API y los mantiene mientras se recargan, para que la
 * pantalla no parpadee. `key` identifica el recurso; `null` lo deja en espera.
 * `revision` cambia cuando algo externo (un pago) invalida lo que se ve.
 */
export function useResource<T>(
  key: string | null,
  load: () => Promise<T>,
  revision: number = 0,
): Resource<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: Error }>({ key });
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });

  const reload = useCallback(async () => {
    if (key === null) return;
    try {
      const data = await latest.current();
      setState({ key, data });
    } catch (error) {
      setState((current) => ({
        key,
        data: current.key === key ? current.data : undefined,
        error: error as Error,
      }));
    }
  }, [key]);

  useEffect(() => {
    void reload();
  }, [reload, revision]);

  const current = state.key === key ? state : { key };
  return {
    data: current.data,
    error: current.error,
    loading: key !== null && current.data === undefined && current.error === undefined,
    reload,
  };
}
