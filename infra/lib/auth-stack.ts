import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import type { Construct } from "constructs";

/** Nombres de los grupos de Cognito. La Lambda decide permisos con el grupo del token. */
export const OWNER_GROUP = "owner";
export const EMPLOYEE_GROUP = "employee";

/** Stack de Identidad: grupo de usuarios, grupos de dueño y empleado, y cliente web. */
export class AuthStack extends Stack {
  public readonly userPool: cognito.UserPool;
  public readonly webClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Sin registro abierto: el dueño invita a sus empleados.
    this.userPool = new cognito.UserPool(this, "UserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 10, requireDigits: true, requireLowercase: true },
    });

    new cognito.UserPoolGroup(this, "OwnerGroup", {
      userPool: this.userPool,
      groupName: OWNER_GROUP,
      description: "Dueño del negocio",
      precedence: 0,
    });
    new cognito.UserPoolGroup(this, "EmployeeGroup", {
      userPool: this.userPool,
      groupName: EMPLOYEE_GROUP,
      description: "Empleado de mostrador",
      precedence: 10,
    });

    // Cliente público para el sitio estático: sin secreto y con SRP.
    this.webClient = this.userPool.addClient("WebClient", {
      generateSecret: false,
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
    });

    // Lo pide el comando que crea las cuentas de prueba.
    new CfnOutput(this, "UserPoolId", { value: this.userPool.userPoolId });
  }
}
