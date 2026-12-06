/**
 * Configuración generada en el despliegue. CDK escribe /config.json junto al
 * sitio con la dirección de la API y los identificadores de Cognito, así que
 * nada de esto se escribe a mano ni se compila dentro del sitio.
 */
export interface AppConfig {
  readonly apiUrl: string;
  readonly region: string;
  readonly userPoolId: string;
  readonly userPoolClientId: string;
}

let cached: Promise<AppConfig> | undefined;

export function loadConfig(): Promise<AppConfig> {
  cached ??= fetch("/config.json", { cache: "no-store" }).then((response) => {
    if (!response.ok) {
      throw new Error(`No se pudo cargar /config.json (${response.status})`);
    }
    return response.json() as Promise<AppConfig>;
  });
  return cached;
}
