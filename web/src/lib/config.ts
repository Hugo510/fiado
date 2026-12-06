/**
 * Configuración generada fuera del código. En AWS, CDK escribe /config.json
 * junto al sitio con la dirección de la API y los identificadores de Cognito.
 * En local lo escribe `npm run dev` apuntando a la API local. Nada de esto se
 * compila dentro del sitio, y el service worker nunca lo guarda.
 */
export interface AppConfig {
  readonly apiUrl: string;
  readonly region: string;
  readonly userPoolId: string;
  readonly userPoolClientId: string;
  /** "dev" solo en local: usuarios ficticios en lugar de Cognito. */
  readonly authMode?: "cognito" | "dev";
}

let cached: Promise<AppConfig> | undefined;

export function loadConfig(): Promise<AppConfig> {
  cached ??= fetch("/config.json", { cache: "no-store" })
    .then((response) => {
      if (!response.ok) {
        throw new Error(`No se pudo cargar /config.json (${response.status})`);
      }
      return response.json() as Promise<AppConfig>;
    })
    .catch((error: unknown) => {
      cached = undefined; // se reintenta en la siguiente llamada
      throw error;
    });
  return cached;
}
