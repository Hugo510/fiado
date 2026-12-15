# 0001. Una sola tabla en DynamoDB

Estado: aceptada (hito 0, diciembre de 2026).

## Contexto

Un pago puede avisarse más de una vez: pey reintenta el webhook y la tienda puede tocar «Verificar el pago» al mismo tiempo. Saldar una deuda toca varios registros a la vez (la entrega, el pago, el cobro, la deuda y el saldo del cliente). La tienda puede pasar días sin movimiento, así que una base de datos encendida por hora no se justifica.

## Decisión

Todos los datos viven en una tabla de DynamoDB con cobro por uso, dos índices secundarios y caducidad automática (TTL). Las llaves empiezan con el negocio (`STORE#<id>`). Saldar un pago es una sola transacción con condiciones: si la entrega o la transacción ya existían, no cambia nada.

Implementación: [`data-stack.ts`](../../infra/lib/data-stack.ts), [`dynamodb_payment_inbox.py`](../../services/src/fiado/infrastructure/dynamodb_payment_inbox.py), [`dynamodb_ledger.py`](../../services/src/fiado/infrastructure/dynamodb_ledger.py). El modelo está en [arquitectura.md](../arquitectura.md#modelo-de-datos-en-dynamodb).

## Consecuencias

- La idempotencia la da la base de datos, sin candados propios ni colas.
- Sin uso no hay costo, y no hay red privada ni servidor que administrar.
- Cada consulta nueva hay que diseñarla contra las llaves y los índices; no hay consultas libres ni reportes con SQL.
- El aislamiento entre negocios depende de que toda llave lleve el negocio, y se cuida en un solo adaptador.
