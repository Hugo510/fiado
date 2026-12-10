import * as fs from "node:fs";
import * as path from "node:path";
import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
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

    this.distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "Fiado: sitio web",
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [
          { function: rewriteFn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      // Sin permiso de listar, S3 responde 403 a lo que no existe.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/404.html" },
      ],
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
