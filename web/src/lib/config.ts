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
  /** «/» sin sesión muestra la página de inicio pública. Sin él, manda a Entrar. */
  readonly publicLanding?: boolean;
  /** El alta de tiendas nuevas está encendida: la página de inicio ofrece «Registrar mi tienda». */
  readonly selfServiceStores?: boolean;
}

let cached: Promise<AppConfig> | undefined;

/**
 * Siempre /config.json, salvo en el segundo entorno local de desarrollo (la
 * tienda de demostración), que comparte carpeta con el normal y usa otro archivo.
 */
const CONFIG_PATH = process.env.NEXT_PUBLIC_FIADO_CONFIG || "/config.json";

export function loadConfig(): Promise<AppConfig> {
  cached ??= fetch(CONFIG_PATH, { cache: "no-store" })
    .then((response) => {
      if (!response.ok) {
        throw new Error(`No se pudo cargar ${CONFIG_PATH} (${response.status})`);
      }
      return response.json() as Promise<AppConfig>;
    })
    .catch((error: unknown) => {
      cached = undefined; // se reintenta en la siguiente llamada
      throw error;
    });
  return cached;
}
