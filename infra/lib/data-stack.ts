import { Stack, type StackProps } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import type { Construct } from "constructs";

/** Atributo con la fecha de caducidad (epoch en segundos) de eventos y entregas de webhook. */
export const TTL_ATTRIBUTE = "expiresAt";
/**
 * Índice 1. Notas de un cliente: GSI1PK = CUST#<customerId>, GSI1SK = DEBT#<fecha>
 * abierta o DEBTX#<fecha de cierre> cerrada. Cobros pendientes: GSI1PK = PENDING,
 * GSI1SK = <vigencia>#<chargeId>, solo mientras el cobro está PENDING.
 */
export const GSI1_NAME = "GSI1";
/** Cobro a partir de la referencia de pey: GSI2PK = PEYREF#<referencia>. */
export const GSI2_NAME = "GSI2";

const STRING = dynamodb.AttributeType.STRING;

/** Stack de Datos: la única tabla de DynamoDB, con dos índices y caducidad automática. */
export class DataStack extends Stack {
  public readonly table: dynamodb.TableV2;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    this.table = new dynamodb.TableV2(this, "Table", {
      partitionKey: { name: "PK", type: STRING },
      sortKey: { name: "SK", type: STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: TTL_ATTRIBUTE,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      globalSecondaryIndexes: [
        {
          indexName: GSI1_NAME,
          partitionKey: { name: "GSI1PK", type: STRING },
          sortKey: { name: "GSI1SK", type: STRING },
        },
        {
          indexName: GSI2_NAME,
          partitionKey: { name: "GSI2PK", type: STRING },
        },
      ],
    });
  }
}
