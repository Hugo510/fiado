/**
 * Errores de inicio de sesión en español. Lógica pura: traduce lo que responde
 * Cognito sin importar la librería, para poder probarla sin navegador.
 */

export type AuthErrorCode =
  | "INVALID_CREDENTIALS"
  | "WEAK_PASSWORD"
  | "TOO_MANY_ATTEMPTS"
  | "OFFLINE"
  | "CODE_MISMATCH"
  | "CODE_EXPIRED"
  | "TEMPORARY_PASSWORD_EXPIRED"
  | "RESET_REQUIRED"
  | "EMAIL_TAKEN"
  | "NOT_CONFIRMED"
  | "UNKNOWN";

export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "AuthError";
  }
}

/** En qué paso falló: el mismo error de Cognito significa cosas distintas en cada uno. */
export type AuthStep =
  | "signIn"
  | "newPassword"
  | "requestReset"
  | "confirmReset"
  | "signUp"
  | "confirmSignUp";

const PASSWORD_RULE =
  "La contraseña necesita al menos 10 caracteres, con letras minúsculas y números.";

const TEXT: Record<AuthErrorCode, string> = {
  // No dice cuál de los dos falló: no revela si el correo tiene cuenta.
  INVALID_CREDENTIALS: "El correo o la contraseña no coinciden.",
  WEAK_PASSWORD: PASSWORD_RULE,
  TOO_MANY_ATTEMPTS: "Demasiados intentos. Espera unos minutos y vuelve a probar.",
  OFFLINE: "Sin conexión. Revisa tu internet y vuelve a intentarlo.",
  CODE_MISMATCH: "El código no coincide. Revisa el correo y escríbelo de nuevo.",
  CODE_EXPIRED: "El código ya venció. Pide uno nuevo.",
  TEMPORARY_PASSWORD_EXPIRED:
    "Tu contraseña temporal ya venció. Pide al dueño del negocio que te invite de nuevo.",
  RESET_REQUIRED: "Tienes que elegir una contraseña nueva. Toca «¿Olvidaste tu contraseña?».",
  EMAIL_TAKEN:
    "Ese correo ya tiene cuenta. Entra con él; si te falta confirmarlo, toca «Ya tengo mi código».",
  NOT_CONFIRMED:
    "Te falta confirmar tu correo. Abre «Registrar mi tienda» y toca «Ya tengo mi código».",
  UNKNOWN: "No pudimos iniciar sesión. Intenta de nuevo.",
};

function codeFor(name: string, message: string, step: AuthStep): AuthErrorCode {
  const detail = message.toLowerCase();
  switch (name) {
    case "NetworkError":
      return "OFFLINE";
    case "LimitExceededException":
    case "TooManyRequestsException":
    case "TooManyFailedAttemptsException":
      return "TOO_MANY_ATTEMPTS";
    case "NotAuthorizedException":
      // Cognito usa el mismo error para varios casos y los distingue en el mensaje.
      if (detail.includes("attempts exceeded")) return "TOO_MANY_ATTEMPTS";
      if (detail.includes("temporary password has expired")) return "TEMPORARY_PASSWORD_EXPIRED";
      if (step === "newPassword") return "UNKNOWN";
      return "INVALID_CREDENTIALS";
    case "UserNotFoundException":
      return step === "confirmReset" ? "CODE_MISMATCH" : "INVALID_CREDENTIALS";
    case "UsernameExistsException":
      return "EMAIL_TAKEN";
    case "UserNotConfirmedException":
      return "NOT_CONFIRMED";
    case "PasswordResetRequiredException":
      return "RESET_REQUIRED";
    case "InvalidPasswordException":
      return "WEAK_PASSWORD";
    case "InvalidParameterException":
      // Al guardar una contraseña, Cognito rechaza así la que no cumple la regla.
      if (step === "newPassword" || step === "confirmReset" || step === "signUp") {
        return "WEAK_PASSWORD";
      }
      return "UNKNOWN";
    case "CodeMismatchException":
      return "CODE_MISMATCH";
    case "ExpiredCodeException":
      return "CODE_EXPIRED";
    default:
      // El navegador reporta así una petición que no salió.
      if (name === "TypeError" && detail.includes("fetch")) return "OFFLINE";
      return detail === "network error" ? "OFFLINE" : "UNKNOWN";
  }
}

/** Convierte cualquier falla de Cognito en un mensaje claro y en español. */
export function toAuthError(error: unknown, step: AuthStep): AuthError {
  if (error instanceof AuthError) return error;
  const shape = (error ?? {}) as { code?: unknown; name?: unknown; message?: unknown };
  const name =
    typeof shape.code === "string" ? shape.code : typeof shape.name === "string" ? shape.name : "";
  const message = typeof shape.message === "string" ? shape.message : "";
  const code = codeFor(name, message, step);
  if (code === "UNKNOWN" && step === "signUp") {
    return new AuthError(code, "No pudimos crear tu cuenta. Intenta de nuevo.");
  }
  if (code === "UNKNOWN" && step === "confirmSignUp") {
    return new AuthError(code, "No pudimos confirmar tu correo. Intenta de nuevo.");
  }
  if (code === "UNKNOWN" && step !== "signIn") {
    return new AuthError(code, "No pudimos guardar la contraseña. Intenta de nuevo.");
  }
  return new AuthError(code, TEXT[code]);
}

export function offlineError(): AuthError {
  return new AuthError("OFFLINE", TEXT.OFFLINE);
}

/**
 * Al pedir el código, estas respuestas no se le muestran a la persona: dirían
 * si el correo tiene cuenta o en qué estado está. La pantalla sigue igual que
 * si el código hubiera salido.
 */
export function resetRequestIsSilent(error: unknown): boolean {
  const name = (error as { code?: string; name?: string } | null)?.code ?? (error as Error)?.name;
  return (
    name === "UserNotFoundException" ||
    name === "NotAuthorizedException" ||
    name === "InvalidParameterException"
  );
}

export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
