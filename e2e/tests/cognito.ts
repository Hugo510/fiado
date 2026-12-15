/**
 * Cognito simulado dentro del navegador de la prueba. El entorno local entra
 * con usuarios ficticios; para recorrer la pantalla de correo y contraseña se
 * intercepta /config.json (modo Cognito) y el servicio de identidad. Nada sale
 * a AWS y todos los identificadores son ficticios.
 */
import type { Page } from "@playwright/test";

const API = `http://localhost:${process.env.LOCAL_API_PORT ?? 8787}`;
const ENDPOINT = "https://cognito-idp.us-east-1.amazonaws.com/**";

export interface FakeCognito {
  /** Operaciones que pidió la página, en orden (InitiateAuth, ForgotPassword…). */
  readonly calls: string[];
  /** La siguiente respuesta de esa operación es este error de Cognito. */
  failNext(operation: string, type: string, message?: string): void;
  /** Las respuestas tardan esto: deja ver el estado de carga. */
  delayMs: number;
}

export async function fakeCognito(
  page: Page,
  options: { firstSignIn?: boolean; selfServiceStores?: boolean } = {},
): Promise<FakeCognito> {
  const failures = new Map<string, { type: string; message: string }>();
  const fake: FakeCognito = {
    calls: [],
    failNext: (operation, type, message = "") => void failures.set(operation, { type, message }),
    delayMs: 0,
  };

  await page.route("**/config.json", (route) =>
    route.fulfill({
      json: {
        apiUrl: API,
        region: "us-east-1",
        userPoolId: "us-east-1_Ficticio01",
        userPoolClientId: "clienteficticio0001",
        authMode: "cognito",
        selfServiceStores: options.selfServiceStores === true,
      },
    }),
  );
  await page.route(ENDPOINT, async (route) => {
    const operation = (route.request().headers()["x-amz-target"] ?? "").split(".").pop() ?? "";
    fake.calls.push(operation);
    if (fake.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, fake.delayMs));
    const reply = (status: number, body: unknown) =>
      route.fulfill({
        status,
        contentType: "application/x-amz-json-1.1",
        body: JSON.stringify(body),
      });
    const failure = failures.get(operation);
    if (failure) {
      failures.delete(operation);
      return reply(400, { __type: failure.type, message: failure.message });
    }
    switch (operation) {
      case "InitiateAuth":
        // Reto SRP con valores ficticios: la librería responde sin validar al servidor.
        return reply(200, {
          ChallengeName: "PASSWORD_VERIFIER",
          ChallengeParameters: {
            SALT: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
            SECRET_BLOCK: Buffer.from("bloque-ficticio-de-prueba").toString("base64"),
            SRP_B: "5f".repeat(380),
            USERNAME: "usuario-ficticio",
            USER_ID_FOR_SRP: "usuario-ficticio",
          },
        });
      case "RespondToAuthChallenge":
        if (options.firstSignIn) {
          return reply(200, {
            ChallengeName: "NEW_PASSWORD_REQUIRED",
            ChallengeParameters: { userAttributes: "{}", requiredAttributes: "[]" },
            Session: "sesion-ficticia",
          });
        }
        return reply(400, {
          __type: "NotAuthorizedException",
          message: "Incorrect username or password.",
        });
      case "ForgotPassword":
        return reply(200, {
          CodeDeliveryDetails: {
            Destination: "d***@t***",
            DeliveryMedium: "EMAIL",
            AttributeName: "email",
          },
        });
      case "ConfirmForgotPassword":
        return reply(200, {});
      case "SignUp":
        return reply(200, {
          UserConfirmed: false,
          UserSub: "00000000-0000-4000-8000-000000000001",
          CodeDeliveryDetails: {
            Destination: "n***@t***",
            DeliveryMedium: "EMAIL",
            AttributeName: "email",
          },
        });
      case "ConfirmSignUp":
        return reply(200, {});
      case "ResendConfirmationCode":
        return reply(200, {
          CodeDeliveryDetails: {
            Destination: "n***@t***",
            DeliveryMedium: "EMAIL",
            AttributeName: "email",
          },
        });
      default:
        return reply(400, { __type: "InvalidParameterException", message: "" });
    }
  });
  return fake;
}
