import { RemovalPolicy } from "aws-cdk-lib";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";

/** Lo que se conservan los registros de todas las funciones. */
export const LOG_RETENTION = logs.RetentionDays.ONE_WEEK;

/**
 * Grupo de registros de una función: guarda una semana y se borra junto con su
 * stack. Sin él, CloudWatch conserva los registros para siempre y siguen
 * costando almacenamiento después de `cdk destroy`.
 */
export function weekLogGroup(scope: Construct, id: string): logs.LogGroup {
  return new logs.LogGroup(scope, id, {
    retention: LOG_RETENTION,
    removalPolicy: RemovalPolicy.DESTROY,
  });
}
