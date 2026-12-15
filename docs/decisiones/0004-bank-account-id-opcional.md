# 0004. `bankAccountId` opcional: la cuenta vinculada a la API key

Estado: aceptada (11 de diciembre de 2026). Sustituye a la configuración obligatoria de los hitos 1 y 2.

## Contexto

Al principio el `bankAccountId` era configuración obligatoria. En la primera prueba real, crear un cobro con el identificador de cuenta que muestra el portal de pey respondió 404 `BANK_ACCOUNT_NOT_FOUND`: la API solo reconoce las cuentas registradas con esa misma API key por `POST /bank-account`. La especificación de pey dice que, si el campo se omite, el pago va a la cuenta CoDi vinculada a la API key ([OpenAPI de pey](https://docs.pey.mx/openapi.json), versión 2026-10-20).

## Decisión

Los cobros se crean sin `bankAccountId`. El parámetro `pey-bank-account-id` es opcional: si no existe, está vacío o dice `PENDIENTE`, no se manda. Un error de permisos o de red al leerlo sí detiene el cobro.

Implementación: [`pey_client.py`](../../services/src/fiado/infrastructure/pey_client.py), [`bootstrap.py`](../../services/src/fiado/entrypoints/bootstrap.py), con pruebas en [`test_bank_account_optional.py`](../../services/tests/test_bank_account_optional.py). El detalle está en [despliegue.md](../despliegue.md#la-cuenta-que-recibe-los-cobros).

## Consecuencias

- Una tienda con su API key cobra sin configurar nada más, y desaparece una causa de error al desplegar.
- El dinero llega a la cuenta que la tienda ve activa en su portal de pey.
- Varios negocios con una sola API key necesitan registrar cada cuenta por la API. Eso es el alta de tiendas, que está hecha y apagada.
- El link de pago de pey no acepta `bankAccountId`, así que las tiendas dadas de alta por ese camino no tendrían link de pago.
