import type { AppConfig } from "@/lib/config";

/**
 * Proveedor de identidad. En AWS es Cognito; en local, dos usuarios ficticios
 * que el servidor de desarrollo reconoce. La aplicación solo conoce esta forma.
 */
export interface AuthProvider {
  /** Token vigente para la API, o `null` si no hay sesión. Renueva si hace falta. */
  getToken(): Promise<string | null>;
  signOut(): Promise<void>;
}

export type SignInResult =
  | { readonly kind: "signedIn" }
  /** Primera entrada de un usuario invitado: debe elegir su contraseña. */
  | { readonly kind: "newPasswordRequired"; complete(newPassword: string): Promise<void> };

export class AuthError extends Error {
  constructor(
    readonly code: "INVALID_CREDENTIALS" | "WEAK_PASSWORD" | "TOO_MANY_ATTEMPTS" | "UNKNOWN",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

// --- Local: usuarios ficticios ---------------------------------------------------

export const DEV_USERS = [
  {
    token: "dev-owner",
    label: "Dueña",
    hint: "Ve el corte del día y puede cancelar o perdonar notas.",
  },
  {
    token: "dev-employee",
    label: "Empleado",
    hint: "Anota fiados y cobra. No ve el corte ni el total por cobrar.",
  },
] as const;

const DEV_KEY = "fiado.dev-token";

export class DevAuth implements AuthProvider {
  async getToken(): Promise<string | null> {
    return window.localStorage.getItem(DEV_KEY);
  }

  async signIn(token: string): Promise<void> {
    window.localStorage.setItem(DEV_KEY, token);
  }

  async signOut(): Promise<void> {
    window.localStorage.removeItem(DEV_KEY);
  }
}

// --- AWS: Cognito con SRP --------------------------------------------------------

const MESSAGES: Record<string, AuthError> = {
  NotAuthorizedException: new AuthError(
    "INVALID_CREDENTIALS",
    "El correo o la contraseña no coinciden.",
  ),
  UserNotFoundException: new AuthError(
    "INVALID_CREDENTIALS",
    "El correo o la contraseña no coinciden.",
  ),
  InvalidPasswordException: new AuthError(
    "WEAK_PASSWORD",
    "La contraseña necesita al menos 10 caracteres, con letras minúsculas y números.",
  ),
  InvalidParameterException: new AuthError(
    "WEAK_PASSWORD",
    "La contraseña necesita al menos 10 caracteres, con letras minúsculas y números.",
  ),
  LimitExceededException: new AuthError(
    "TOO_MANY_ATTEMPTS",
    "Demasiados intentos. Espera unos minutos y vuelve a probar.",
  ),
  TooManyRequestsException: new AuthError(
    "TOO_MANY_ATTEMPTS",
    "Demasiados intentos. Espera unos minutos y vuelve a probar.",
  ),
};

function toAuthError(error: unknown): AuthError {
  const name = (error as { code?: string; name?: string })?.code ?? (error as Error)?.name ?? "";
  return MESSAGES[name] ?? new AuthError("UNKNOWN", "No pudimos iniciar sesión. Intenta de nuevo.");
}

export class CognitoAuth implements AuthProvider {
  constructor(private readonly config: AppConfig) {}

  /** La librería se carga solo cuando hace falta: en local nunca se descarga. */
  private async pool() {
    const { CognitoUserPool } = await import("amazon-cognito-identity-js");
    return new CognitoUserPool({
      UserPoolId: this.config.userPoolId,
      ClientId: this.config.userPoolClientId,
    });
  }

  async getToken(): Promise<string | null> {
    const user = (await this.pool()).getCurrentUser();
    if (!user) return null;
    return new Promise((resolve) => {
      // getSession renueva el token con el de refresco cuando ya venció.
      user.getSession(
        (error: Error | null, session: { isValid(): boolean; getAccessToken(): { getJwtToken(): string } } | null) =>
          resolve(!error && session?.isValid() ? session.getAccessToken().getJwtToken() : null),
      );
    });
  }

  async signIn(email: string, password: string): Promise<SignInResult> {
    const { AuthenticationDetails, CognitoUser } = await import("amazon-cognito-identity-js");
    const user = new CognitoUser({ Username: email.trim().toLowerCase(), Pool: await this.pool() });
    const details = new AuthenticationDetails({
      Username: email.trim().toLowerCase(),
      Password: password,
    });
    return new Promise<SignInResult>((resolve, reject) => {
      user.authenticateUser(details, {
        onSuccess: () => resolve({ kind: "signedIn" }),
        onFailure: (error: unknown) => reject(toAuthError(error)),
        newPasswordRequired: () =>
          resolve({
            kind: "newPasswordRequired",
            complete: (newPassword: string) =>
              new Promise<void>((done, fail) => {
                user.completeNewPasswordChallenge(
                  newPassword,
                  {},
                  {
                    onSuccess: () => done(),
                    onFailure: (error: unknown) => fail(toAuthError(error)),
                  },
                );
              }),
          }),
      });
    });
  }

  async signOut(): Promise<void> {
    (await this.pool()).getCurrentUser()?.signOut();
  }
}
