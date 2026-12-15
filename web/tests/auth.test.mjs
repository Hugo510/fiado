// Mensajes de inicio de sesión: lógica pura, sin navegador ni Cognito.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AuthError,
  looksLikeEmail,
  resetRequestIsSilent,
  toAuthError,
} from "../src/features/sesion/authErrors.ts";

const cognito = (code, message = "") => Object.assign(new Error(message), { code });

test("contraseña incorrecta y usuario inexistente dicen lo mismo", () => {
  const wrong = toAuthError(cognito("NotAuthorizedException", "Incorrect username or password."), "signIn");
  const missing = toAuthError(cognito("UserNotFoundException", "User does not exist."), "signIn");
  assert.equal(wrong.code, "INVALID_CREDENTIALS");
  assert.equal(wrong.message, "El correo o la contraseña no coinciden.");
  assert.equal(missing.message, wrong.message);
});

test("demasiados intentos se distingue de una contraseña incorrecta", () => {
  for (const error of [
    cognito("NotAuthorizedException", "Password attempts exceeded"),
    cognito("LimitExceededException", "Attempt limit exceeded, please try after some time."),
    cognito("TooManyRequestsException"),
  ]) {
    const mapped = toAuthError(error, "signIn");
    assert.equal(mapped.code, "TOO_MANY_ATTEMPTS");
    assert.match(mapped.message, /Demasiados intentos/);
  }
});

test("sin conexión tiene su propio mensaje", () => {
  assert.equal(toAuthError(cognito("NetworkError", "Network error"), "signIn").code, "OFFLINE");
  assert.equal(toAuthError(new TypeError("Failed to fetch"), "signIn").code, "OFFLINE");
  assert.match(toAuthError(new Error("Network error"), "confirmReset").message, /Sin conexión/);
});

test("la contraseña temporal vencida manda con el dueño", () => {
  const mapped = toAuthError(
    cognito(
      "NotAuthorizedException",
      "Temporary password has expired and must be reset by an administrator.",
    ),
    "signIn",
  );
  assert.equal(mapped.code, "TEMPORARY_PASSWORD_EXPIRED");
  assert.match(mapped.message, /te invite de nuevo/);
});

test("el mismo error de Cognito se explica según el paso", () => {
  assert.equal(toAuthError(cognito("InvalidParameterException"), "newPassword").code, "WEAK_PASSWORD");
  assert.equal(toAuthError(cognito("InvalidParameterException"), "confirmReset").code, "WEAK_PASSWORD");
  assert.equal(toAuthError(cognito("InvalidParameterException"), "signIn").code, "UNKNOWN");
  assert.equal(toAuthError(cognito("InvalidPasswordException"), "confirmReset").code, "WEAK_PASSWORD");
});

test("el código que no coincide y el vencido se explican por separado", () => {
  assert.match(toAuthError(cognito("CodeMismatchException"), "confirmReset").message, /no coincide/);
  assert.match(toAuthError(cognito("ExpiredCodeException"), "confirmReset").message, /venció/);
  // Con una cuenta que no existe, Cognito responde como código equivocado.
  assert.equal(toAuthError(cognito("UserNotFoundException"), "confirmReset").code, "CODE_MISMATCH");
});

test("todos los mensajes están en español y un error desconocido no filtra el original", () => {
  const unknown = toAuthError(cognito("InternalErrorException", "Something went wrong"), "signIn");
  assert.equal(unknown.message, "No pudimos iniciar sesión. Intenta de nuevo.");
  assert.equal(
    toAuthError(cognito("InternalErrorException", "boom"), "confirmReset").message,
    "No pudimos guardar la contraseña. Intenta de nuevo.",
  );
  const already = new AuthError("OFFLINE", "x");
  assert.equal(toAuthError(already, "signIn"), already);
  assert.equal(toAuthError(null, "signIn").code, "UNKNOWN");
});

test("pedir el código no revela si el correo tiene cuenta", () => {
  assert.equal(resetRequestIsSilent(cognito("UserNotFoundException")), true);
  // Cuenta invitada que nunca ha entrado: Cognito no deja restablecerla.
  assert.equal(resetRequestIsSilent(cognito("NotAuthorizedException")), true);
  assert.equal(resetRequestIsSilent(cognito("InvalidParameterException")), true);
  assert.equal(resetRequestIsSilent(cognito("LimitExceededException")), false);
  assert.equal(resetRequestIsSilent(cognito("NetworkError")), false);
});

test("el correo se valida antes de enviar", () => {
  assert.equal(looksLikeEmail(" duena@tienda.example "), true);
  assert.equal(looksLikeEmail("duena@tienda"), false);
  assert.equal(looksLikeEmail("duena tienda@x.mx"), false);
  assert.equal(looksLikeEmail(""), false);
});

test("registro: correo ya usado, correo sin confirmar y contraseña débil", () => {
  assert.equal(toAuthError({ code: "UsernameExistsException" }, "signUp").code, "EMAIL_TAKEN");
  assert.equal(toAuthError({ code: "UserNotConfirmedException" }, "signIn").code, "NOT_CONFIRMED");
  assert.equal(toAuthError({ code: "InvalidParameterException" }, "signUp").code, "WEAK_PASSWORD");
  assert.equal(toAuthError({ code: "CodeMismatchException" }, "confirmSignUp").code, "CODE_MISMATCH");
  assert.match(toAuthError({ code: "Otro" }, "signUp").message, /No pudimos crear tu cuenta/);
  assert.match(toAuthError({ code: "Otro" }, "confirmSignUp").message, /No pudimos confirmar tu correo/);
});
