import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import type { Construct } from "constructs";

/** Nombres de los grupos de Cognito. La Lambda decide permisos con el grupo del token. */
export const OWNER_GROUP = "owner";
export const EMPLOYEE_GROUP = "employee";

export interface AuthStackProps extends StackProps {
  /**
   * Registro abierto con verificación por correo. Solo con el interruptor
   * `selfServiceStores`: quien se registra nace sin grupo y sin negocio, y no
   * ve nada hasta dar de alta su tienda.
   */
  readonly selfSignUp?: boolean;
}

/** Stack de Identidad: grupo de usuarios, grupos de dueño y empleado, y cliente web. */
export class AuthStack extends Stack {
  public readonly userPool: cognito.UserPool;
  public readonly webClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: AuthStackProps = {}) {
    super(scope, id, props);

    // Los correos de Cognito salen en español. Con la dirección del sitio
    // (contexto webUrl, la misma que usa el despliegue) la invitación dice dónde entrar.
    const webUrl = this.node.tryGetContext("webUrl") as string | undefined;
    const where = webUrl ? `Entra en ${webUrl}` : "Entra a Fiado";

    const selfSignUp = props.selfSignUp === true;
    // El mismo código sirve para recuperar la contraseña y, con el registro
    // abierto, para confirmar el correo de una cuenta nueva.
    const codeHelp = selfSignUp
      ? "Escríbelo en la pantalla donde lo pediste. Vence en una hora.<br><br>" +
        "Si no lo pediste, ignora este correo: nada cambia en tu cuenta."
      : "Escríbelo en la pantalla donde lo pediste para elegir una contraseña nueva. " +
        "Vence en una hora.<br><br>" +
        "Si no lo pediste, ignora este correo: tu contraseña sigue igual.";

    // Sin registro abierto, salvo con el alta de tiendas: el dueño invita a sus empleados.
    this.userPool = new cognito.UserPool(this, "UserPool", {
      selfSignUpEnabled: selfSignUp,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 10, requireDigits: true, requireLowercase: true },
      // Invitación: llega al crear la cuenta, con la contraseña temporal.
      userInvitation: {
        emailSubject: "Tu invitación a Fiado",
        emailBody:
          "Hola.<br><br>Te invitaron a Fiado, la libreta de fiado de la tienda.<br><br>" +
          "Tu usuario: {username}<br>Tu contraseña temporal: {####}<br><br>" +
          `${where} con ese correo y esa contraseña. La primera vez vas a elegir una ` +
          "contraseña nueva que solo tú conozcas.<br><br>" +
          "Si no esperabas esta invitación, ignora este correo.",
        smsMessage: "Fiado: tu usuario es {username} y tu contraseña temporal es {####}",
      },
      // Plantilla de verificación: es la que Cognito usa para el código de
      // «¿Olvidaste tu contraseña?» (ForgotPassword), siempre con código.
      userVerification: {
        emailStyle: cognito.VerificationEmailStyle.CODE,
        emailSubject: "Tu código de Fiado",
        emailBody: `Tu código de Fiado es {####}<br><br>${codeHelp}`,
        smsMessage: "Tu código de Fiado es {####}",
      },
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
