# 0003. Parameter Store en lugar de Secrets Manager

Estado: aceptada (10 de diciembre de 2026).

## Contexto

Fiado guarda tres o cuatro secretos por instalación: la llave de pey, el secreto del webhook, la llave que firma los enlaces y, si hace falta, el `bankAccountId`. Secrets Manager cobra 0.40 dólares por secreto al mes aunque nadie use la aplicación ([precios de Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/), consultados el 10 de diciembre de 2026). Los parámetros estándar de Parameter Store no tienen cargo ([precios de Systems Manager](https://aws.amazon.com/systems-manager/pricing/)).

## Decisión

Los secretos son parámetros `SecureString` de Parameter Store bajo `/fiado/<storeId>/`, cifrados con la llave administrada por AWS. Se crean a mano. Cada Lambda lee en ejecución solo los que le tocan y los guarda en memoria cinco minutos como máximo.

Implementación: [`secrets.py`](../../services/src/fiado/infrastructure/secrets.py), [`api-stack.ts`](../../infra/lib/api-stack.ts). Los pasos están en [despliegue.md](../despliegue.md#3-crear-los-secretos-a-mano).

## Consecuencias

- El costo fijo de los secretos es cero.
- Ningún secreto pasa por el repositorio, por CDK ni por variables de entorno.
- CloudFormation no crea parámetros cifrados: hay un paso manual en el despliegue, y el webhook responde 503 hasta que su secreto existe.
- No hay rotación automática. Rotar es volver a escribir el parámetro; surte efecto en cinco minutos.
