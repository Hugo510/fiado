import { loadConfig } from "./config";
import { isOnline } from "./online";
import { serverMessage } from "./serverMessage";

/** No hay conexión. Fiado no guarda fiados ni cobros para enviarlos después. */
export class OfflineError extends Error {
  constructor() {
    super("Sin conexión. Vuelve a intentarlo cuando tengas internet.");
    this.name = "OfflineError";
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** El cuerpo de la respuesta, para errores que traen algo más que el mensaje. */
    readonly data: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiRequest {
  readonly method?: "GET" | "POST" | "PUT" | "DELETE";
  readonly body?: unknown;
  readonly token?: string;
  /** Evita cobros duplicados por doble toque. */
  readonly idempotencyKey?: string;
}

/**
 * Llama a la API de Fiado. Sin conexión falla de inmediato con `OfflineError`:
 * ninguna operación se encola ni se responde desde una copia guardada.
 */
export async function apiFetch<T>(path: string, request: ApiRequest = {}): Promise<T> {
  if (!isOnline()) throw new OfflineError();

  const { apiUrl } = await loadConfig();
  const headers: Record<string, string> = { accept: "application/json" };
  if (request.token) headers.authorization = `Bearer ${request.token}`;
  if (request.body !== undefined) headers["content-type"] = "application/json";
  if (request.idempotencyKey) headers["idempotency-key"] = request.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method: request.method ?? "GET",
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      cache: "no-store",
    });
  } catch {
    // La red cayó a media petición, aunque el dispositivo diga tener conexión.
    throw new OfflineError();
  }

  const data: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = (data ?? {}) as { code?: string; status?: string; message?: string };
    throw new ApiError(
      response.status,
      error.code ?? error.status ?? "ERROR",
      serverMessage(response.status, error),
      (data ?? {}) as Record<string, unknown>,
    );
  }
  return data as T;
}
