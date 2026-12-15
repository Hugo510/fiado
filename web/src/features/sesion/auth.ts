import type { AppConfig } from "@/lib/config";
import { resetRequestIsSilent, toAuthError } from "./authErrors";

export { AuthError } from "./authErrors";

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

/** En local, quien registra una tienda es un usuario ficticio nuevo, sin negocio. */
export function newDevToken(): string {
  return `dev-nueva-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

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
        onFailure: (error: unknown) => reject(toAuthError(error, "signIn")),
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
                    onFailure: (error: unknown) => fail(toAuthError(error, "newPassword")),
                  },
                );
              }),
          }),
      });
    });
  }

  private async user(email: string) {
    const { CognitoUser } = await import("amazon-cognito-identity-js");
    return new CognitoUser({ Username: email.trim().toLowerCase(), Pool: await this.pool() });
  }

  /**
   * Pide a Cognito el código para elegir contraseña nueva; llega al correo
   * verificado de la cuenta. Termina igual exista o no la cuenta.
   */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.user(email);
    return new Promise<void>((resolve, reject) => {
      const failed = (error: unknown) =>
        resetRequestIsSilent(error) ? resolve() : reject(toAuthError(error, "requestReset"));
      user.forgotPassword({
        onSuccess: () => resolve(),
        inputVerificationCode: () => resolve(),
        onFailure: failed,
      });
    });
  }

  /** Guarda la contraseña nueva con el código que llegó al correo. */
  async confirmPasswordReset(email: string, code: string, newPassword: string): Promise<void> {
    const user = await this.user(email);
    return new Promise<void>((resolve, reject) => {
      user.confirmPassword(code.trim(), newPassword, {
        onSuccess: () => resolve(),
        onFailure: (error: unknown) => reject(toAuthError(error, "confirmReset")),
      });
    });
  }

  /**
   * Crea la cuenta de quien registra su tienda. Cognito manda un código al
   * correo; hasta confirmarlo no se puede entrar. La cuenta nace sin grupo.
   */
  async signUp(email: string, password: string): Promise<void> {
    const { CognitoUserAttribute } = await import("amazon-cognito-identity-js");
    const username = email.trim().toLowerCase();
    const pool = await this.pool();
    return new Promise<void>((resolve, reject) => {
      pool.signUp(
        username,
        password,
        [new CognitoUserAttribute({ Name: "email", Value: username })],
        [],
        (error) => (error ? reject(toAuthError(error, "signUp")) : resolve()),
      );
    });
  }

  /** Confirma el correo con el código que llegó. */
  async confirmSignUp(email: string, code: string): Promise<void> {
    const user = await this.user(email);
    return new Promise<void>((resolve, reject) => {
      user.confirmRegistration(code.trim(), false, (error: unknown) =>
        error ? reject(toAuthError(error, "confirmSignUp")) : resolve(),
      );
    });
  }

  async resendSignUpCode(email: string): Promise<void> {
    const user = await this.user(email);
    return new Promise<void>((resolve, reject) => {
      user.resendConfirmationCode((error: unknown) =>
        error ? reject(toAuthError(error, "confirmSignUp")) : resolve(),
      );
    });
  }

  async signOut(): Promise<void> {
    (await this.pool()).getCurrentUser()?.signOut();
  }
}
