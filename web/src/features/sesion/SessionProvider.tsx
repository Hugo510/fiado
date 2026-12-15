"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, apiFetch, type ApiRequest } from "@/lib/api";
import { loadConfig } from "@/lib/config";
import { markDemoStore } from "@/lib/demo";
import type { Me } from "@/lib/types";
import { CognitoAuth, DevAuth, type AuthProvider, type SignInResult } from "./auth";

/** `noStore`: entró, pero su cuenta todavía no tiene una tienda dada de alta. */
type Status = "loading" | "signedOut" | "signedIn" | "noStore" | "unavailable";

interface Session {
  readonly status: Status;
  readonly me: Me | null;
  readonly isOwner: boolean;
  /** "dev" en local: se entra eligiendo un usuario ficticio. */
  readonly authMode: "cognito" | "dev";
  signInDev(token: string): Promise<void>;
  signInWithPassword(email: string, password: string): Promise<SignInResult>;
  /** Manda al correo el código para elegir contraseña nueva. */
  requestPasswordReset(email: string): Promise<void>;
  confirmPasswordReset(email: string, code: string, newPassword: string): Promise<void>;
  /** El alta de tiendas está encendida en este despliegue. */
  readonly canRegister: boolean;
  /** Crea la cuenta de quien registra su tienda; falta confirmar el correo. */
  signUp(email: string, password: string): Promise<void>;
  confirmSignUp(email: string, code: string): Promise<void>;
  resendSignUpCode(email: string): Promise<void>;
  /** Vuelve a leer quién es el usuario, tras iniciar sesión. */
  refresh(): Promise<void>;
  signOut(): Promise<void>;
  /** Llama a la API con el token de la sesión. Un 401 cierra la sesión. */
  api<T>(path: string, request?: Omit<ApiRequest, "token">): Promise<T>;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [authMode, setAuthMode] = useState<"cognito" | "dev">("cognito");
  const [canRegister, setCanRegister] = useState(false);
  const provider = useRef<AuthProvider | null>(null);

  const refresh = useCallback(async () => {
    try {
      const config = await loadConfig();
      const mode = config.authMode === "dev" ? "dev" : "cognito";
      provider.current ??= mode === "dev" ? new DevAuth() : new CognitoAuth(config);
      setAuthMode(mode);
      setCanRegister(config.selfServiceStores === true);
      const token = await provider.current.getToken();
      if (!token) {
        setMe(null);
        setStatus("signedOut");
        return;
      }
      const found = await apiFetch<Me>("/api/me", { token });
      markDemoStore(found.store.demo);
      setMe(found);
      setStatus("signedIn");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "NO_STORE") {
        // La sesión vale: lo que falta es dar de alta la tienda.
        setMe(null);
        setStatus("noStore");
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        await provider.current?.signOut();
        setMe(null);
        setStatus("signedOut");
      } else {
        // Sin conexión o sin configuración: no se sabe quién es, pero tampoco se le saca.
        setStatus((current) => (current === "signedIn" ? current : "unavailable"));
      }
    }
  }, []);

  useEffect(() => {
    // Carga inicial de la sesión. El estado cambia cuando responde la API, no
    // dentro del efecto.
    let active = true;
    void loadConfig()
      .catch(() => undefined)
      .then(() => (active ? refresh() : undefined));
    return () => {
      active = false;
    };
  }, [refresh]);

  const signOut = useCallback(async () => {
    await provider.current?.signOut();
    setMe(null);
    setStatus("signedOut");
  }, []);

  const api = useCallback(
    async <T,>(path: string, request: Omit<ApiRequest, "token"> = {}): Promise<T> => {
      const token = (await provider.current?.getToken()) ?? undefined;
      try {
        return await apiFetch<T>(path, { ...request, token });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) await signOut();
        throw error;
      }
    },
    [signOut],
  );

  const value = useMemo<Session>(
    () => ({
      status,
      me,
      isOwner: me?.user.role === "owner",
      authMode,
      async signInDev(token) {
        if (!(provider.current instanceof DevAuth)) throw new Error("Solo en local");
        await provider.current.signIn(token);
        await refresh();
      },
      async signInWithPassword(email, password) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        const result = await provider.current.signIn(email, password);
        if (result.kind === "signedIn") await refresh();
        return result;
      },
      async requestPasswordReset(email) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        await provider.current.requestPasswordReset(email);
      },
      async confirmPasswordReset(email, code, newPassword) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        await provider.current.confirmPasswordReset(email, code, newPassword);
      },
      canRegister,
      async signUp(email, password) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        await provider.current.signUp(email, password);
      },
      async confirmSignUp(email, code) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        await provider.current.confirmSignUp(email, code);
      },
      async resendSignUpCode(email) {
        if (!(provider.current instanceof CognitoAuth)) throw new Error("Solo con Cognito");
        await provider.current.resendSignUpCode(email);
      },
      refresh,
      signOut,
      api,
    }),
    [status, me, authMode, canRegister, refresh, signOut, api],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession necesita <SessionProvider>");
  return session;
}
