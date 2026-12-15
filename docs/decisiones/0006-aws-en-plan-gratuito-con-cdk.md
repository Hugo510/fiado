# 0006. AWS en plan gratuito, con CDK

Estado: aceptada (hito 0; plan gratuito confirmado el 10 de diciembre de 2026).

## Contexto

Una tiendita no puede pagar infraestructura que cobra por hora, y el proyecto debía poder levantarse y borrarse completo durante el hackatón. La cuenta de AWS es nueva y está en el plan gratuito, que asigna la región (a México le toca `us-east-2`) y no admite funciones entre regiones ni AWS WAF con CloudFront ([servicios del plan gratuito](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html), consultado el 10 de diciembre de 2026).

## Decisión

Toda la infraestructura está en AWS CDK con TypeScript, en cuatro stacks: datos, identidad, API y web. Solo se usan servicios con cobro por uso: Lambda, HTTP API, DynamoDB, Cognito, S3, CloudFront, EventBridge Scheduler, SQS, SNS y Parameter Store.

Implementación: [`infra/lib/`](../../infra/lib/), con pruebas sobre los stacks sintetizados en [`stacks.test.ts`](../../infra/test/stacks.test.ts). Costos y pasos en [despliegue.md](../despliegue.md).

## Consecuencias

- Un comando despliega o borra todo, y CI sintetiza los stacks en cada PR.
- El costo estimado es de 0.05 a 3.05 dólares al mes por variante. La estimación es nuestra, con precios de lista; está desglosada en [despliegue.md](../despliegue.md#costo-mensual-estimado).
- Sin WAF: la protección contra abuso son los límites de API Gateway y los de la aplicación.
- El plan gratuito termina a los seis meses o al agotarse los créditos; para seguir hay que pasar la cuenta al plan de pago.
- Los secretos se crean a mano (ver [0003](0003-parameter-store-en-lugar-de-secrets-manager.md)).
