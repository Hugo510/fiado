import * as fs from "node:fs";
import * as path from "node:path";
import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import type { Construct } from "constructs";
import { weekLogGroup } from "./log-group";

export interface WebStackProps extends StackProps {
  readonly apiUrl: string;
  readonly userPool: cognito.IUserPool;
  readonly userPoolClient: cognito.IUserPoolClient;
  /** Carpeta con el sitio exportado por Next.js (web/out). */
  readonly webAssetPath: string;
  /** Cómo viaja la política de contenido (CSP). Por defecto, solo informa. */
  readonly contentSecurityPolicy?: ContentSecurityPolicyMode;
}

/**
 * `report-only` manda la política en Content-Security-Policy-Report-Only: el
 * navegador avisa en la consola de lo que bloquearía, sin bloquear nada.
 * `enforce` la aplica. `off` no la manda.
 */
export type ContentSecurityPolicyMode = "enforce" | "report-only" | "off";
export const DEFAULT_CONTENT_SECURITY_POLICY: ContentSecurityPolicyMode = "report-only";

/** Lo que el sitio no usa queda negado; lo que no aparece conserva el permiso del navegador. */
// El sitio no lee códigos QR: los dibuja. Por eso la cámara también va negada.
export const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";

/**
 * La política de contenido del sitio. Las únicas direcciones ajenas son las dos
 * a las que el sitio habla: la API y Cognito de esta instalación.
 *
 * La exportación estática de Next.js trae sus datos en <script> en línea,
 * distintos en cada página, y `next/image` pone estilos en línea: por eso
 * script-src y style-src llevan 'unsafe-inline'. Los códigos QR son SVG en el
 * propio documento: no hacen falta blob: ni imágenes de otro origen.
 */
export function contentSecurityPolicy(apiOrigin: string, cognitoOrigin: string): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin} ${cognitoOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

// Next.js exporta cada ruta como <ruta>/index.html y S3 no resuelve carpetas.
const REWRITE_TO_INDEX = `
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.endsWith('/')) {
    request.uri = uri + 'index.html';
  } else if (uri.lastIndexOf('.') <= uri.lastIndexOf('/')) {
    request.uri = uri + '/index.html';
  }
  return request;
}
`;

/** Stack Web: bucket privado, distribución de CloudFront y carga del sitio compilado. */
export class WebStack extends Stack {
  public readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);

    if (!fs.existsSync(path.join(props.webAssetPath, "index.html"))) {
      throw new Error(
        `No existe el sitio compilado en ${props.webAssetPath}. ` +
          "Ejecuta `npm run build` en web/ antes de sintetizar.",
      );
    }

    const bucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
    });

    const rewriteFn = new cloudfront.Function(this, "RewriteToIndex", {
      code: cloudfront.FunctionCode.fromInline(REWRITE_TO_INDEX),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: "Resuelve rutas de la exportación estática a su index.html",
    });

    const cspMode = props.contentSecurityPolicy ?? DEFAULT_CONTENT_SECURITY_POLICY;
    const csp = contentSecurityPolicy(
      props.apiUrl,
      // El mismo punto de acceso que arma la librería de Cognito del sitio.
      `https://cognito-idp.${this.region}.${this.urlSuffix}`,
    );
    const headersPolicy = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      comment: "Fiado: cabeceras de seguridad del sitio",
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        ...(cspMode === "enforce"
          ? { contentSecurityPolicy: { contentSecurityPolicy: csp, override: true } }
          : {}),
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: "Permissions-Policy", value: PERMISSIONS_POLICY, override: true },
          ...(cspMode === "report-only"
            ? [{ header: "Content-Security-Policy-Report-Only", value: csp, override: true }]
            : []),
        ],
      },
    });

    this.distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "Fiado: sitio web",
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: headersPolicy,
        functionAssociations: [
          { function: rewriteFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      // Lo que no existe sale con la página 404 del sitio y estado 404. Sin permiso
      // de listar, S3 responde 403 a lo que falta; el 404 cubre el caso contrario.
      // La reescritura corre antes, sobre la petición: no toca esta página.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 404,
        responsePagePath: "/404.html",
      })),
    });

    // La configuración se genera en el despliegue; el sitio la lee de /config.json.
    new s3deploy.BucketDeployment(this, "DeploySite", {
      destinationBucket: bucket,
      sources: [
        // El config.json local de desarrollo nunca se sube; el de abajo lo sustituye.
        s3deploy.Source.asset(props.webAssetPath, { exclude: ["config.json", "config.demo.json"] }),
        s3deploy.Source.jsonData("config.json", {
          apiUrl: props.apiUrl,
          region: this.region,
          userPoolId: props.userPool.userPoolId,
          userPoolClientId: props.userPoolClient.userPoolClientId,
        }),
      ],
      // Sin esta cabecera el navegador decide por su cuenta cuánto guarda cada
      // archivo y puede mostrar la interfaz anterior tras un despliegue. Con ella
      // pregunta siempre si cambió (respuesta 304 si no). Los archivos con hash
      // los sigue sirviendo al instante el service worker desde su caché.
      cacheControl: [s3deploy.CacheControl.noCache()],
      distribution: this.distribution,
      distributionPaths: ["/*"],
      // La función que sube el sitio también deja registros.
      logGroup: weekLogGroup(this, "DeploySiteLogs"),
    });

    new CfnOutput(this, "SiteUrl", {
      value: `https://${this.distribution.distributionDomainName}`,
    });
  }
}
