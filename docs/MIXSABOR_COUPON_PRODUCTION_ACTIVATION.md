# MIXSABOR · Configuración y activación del motor de cupones

La colección vacía `coupons` ya existe en `ricoSaborCubano` de Atlas. F01.3 no añade colecciones, índices ni documentos en Atlas. Las instrucciones siguientes requieren una ventana de cambio autorizada.

## Colecciones e índices

| Colección | Índices y datos |
| --- | --- |
| `coupons` | `_id_` único por código normalizado. Durante la reconciliación se inserta o actualiza el registro **archivado e inhabilitado** de PRIMER10. |
| `coupon_lifecycle` | `_id_` único. Documento `checkout` con versión inicial 0 para el bloqueo de la transacción. |
| `coupon_redemptions` | `_id_` único por pedido; `coupon_redemption_usage` en `code,state,aliases`; `coupon_redemption_first_order` en `aliases,state`. Estados y snapshots históricos. |
| `coupon_assignments` | `_id_` único por código y cliente; `coupon_assignment_identity` en `code,aliases`; `coupon_assignment_source` en `sourceOrderId`. |
| `coupon_paid_history` | `_id_` único por pedido; `coupon_paid_identity` en `aliases`. |

Los índices anteriores son ascendentes. El motor reutiliza las colecciones configuradas de pedidos y clientes. Verificar los índices existentes `orderId_unique` y `orders_idempotencyKey_unique` (parcial para claves string) y la unicidad del email de cliente. El script de cupones no modifica sus índices ni documentos.

## Variables del backend

| Variable | Finalidad |
| --- | --- |
| `MONGODB_URI` | Conexión al replica set de destino mediante el secreto ya configurado. Alias legado `MONGO_URI`. |
| `MONGODB_DB_NAME` | Nombre de destino, `ricoSaborCubano` para el corte autorizado. Admite `MONGO_DB_NAME` o nombre en URI. |
| `MONGODB_ORDERS_COLLECTION`, `MONGODB_CUSTOMERS_COLLECTION` | Overrides existentes. Conservar los valores actuales si los hay; por defecto `orders` y `customers`. |
| `COUPON_ENGINE_ENABLED` | Ausente o `false` desactiva el motor general. `true` lo activa; PRIMER10 ya está retirado para nuevas compras en ambos estados. Debe ser uniforme. |
| `COUPON_ACCEPT_NEW` | Con el motor activo, `false` pausa nuevas reservas y recompensas automáticas sin reactivar PRIMER10. `true` o ausente admite nuevas operaciones. Usar valores explícitos durante la ventana. |

El frontend obtiene el modo a través de `GET /api/coupons/capabilities`, mediante `engineEnabled` y `acceptsNew`. Carece de variables de activación propias.

## Orden del corte

1. Confirmar destino, disponibilidad de transacciones y respaldo del punto de corte según el procedimiento de operación. Distribuir el frontend y el backend compatibles con el motor todavía apagado y `COUPON_ACCEPT_NEW=false`. Comprobar la versión accesible y la respuesta `engineEnabled: false`, `acceptsNew: false`.
2. Ejecutar desde `Backend`, con las variables del destino autorizado, `node scripts/diagnose-primer10.js --dry-run`. Es de solo lectura y muestra cantidades de reservas, consumos, liberaciones, conflictos e índices por nombre. Los conflictos incluyen códigos normalizados incompatibles, marcadores de cliente sin pedido reconciliable y discrepancias en importes, estado o identidad. Conservar el informe agregado; resolver los conflictos antes de seguir.
3. En mantenimiento, bloquear la creación y mutación de pedidos, confirmaciones, cancelaciones, borrados y edición de cupones en todas las instancias. Detener también el proceso que ejecuta la expiración automática. Drenar operaciones en curso. Repetir el dry-run. Con el motor apagado, ejecutar `node scripts/diagnose-primer10.js --apply --database ricoSaborCubano`. El script valida el destino y el flag, prepara índices y vuelve a diagnosticar dentro de la transacción de staging. Es idempotente antes de cursar tráfico. Un error obliga a resolverlo y volver a verificar, dado que los índices se preparan antes de la transacción.
4. Antes de abrir tráfico, repetir el dry-run. Comprobar que no hay conflictos ni índices faltantes, que PRIMER10 está archivado y que `coupon_lifecycle/checkout` existe con versión 0. Comparar las cantidades agregadas con el informe de corte y mantener el descuento contratado de los pedidos pendientes.
5. Con el acceso de escritura aún cerrado, desplegar `COUPON_ENGINE_ENABLED=true` y `COUPON_ACCEPT_NEW=false` en todas las instancias. Verificar `engineEnabled: true`, `acceptsNew: false`, la ausencia de oferta antigua en la interfaz y la respuesta de pausa para nuevas cotizaciones. Comprobar lectura administrativa e histórica.
6. Tras la autorización de salida, establecer `COUPON_ACCEPT_NEW=true` en todas las instancias. Restaurar los escritores y la expiración. Observar las primeras reservas, confirmaciones y cancelaciones autorizadas. Revisar latencia, conflictos de última unidad y discrepancias de totales. No sembrar campañas de prueba en producción.

## Rollback con redenciones preservadas

- **Antes de tráfico.** Mantener mantenimiento y el motor apagado. Si únicamente se revierte el despliegue, conservar los datos staged y revisar un nuevo diagnóstico antes de reintentar. Si además se necesita deshacer el staging, utilizar `rollbackPrimer10Staging` en una transacción con autorización específica, versión 0 y respaldo del catálogo. La función elimina únicamente filas identificadas por la migración. Los índices preparados pueden permanecer.
- **Después de tráfico.** Mantener `COUPON_ENGINE_ENABLED=true` y poner `COUPON_ACCEPT_NEW=false` en todo el backend compatible. Esto admite pedidos sin cupones, replay idempotente y liquidación de reservas existentes, y mantiene retirado PRIMER10. Preservar catálogo, redenciones, asignaciones y snapshots. Conservar el backend de liquidación compatible aunque se revierta solo el frontend. Si no puede funcionar ese backend, poner checkout y operadores en mantenimiento y reconciliar los pedidos gestionados antes de plantear un cambio de motor.
- Verificar que una petición con cupón nuevo recibe `COUPON_PAUSED`, que una repetición del pedido ya creado devuelve su resultado y que las operaciones de pago o cancelación autorizadas conservan el estado correcto. Las entregas completadas durante una pausa no generan una nueva recompensa automática; si se necesita regularización, revisar los pedidos y asignar por el procedimiento administrativo aprobado.

La activación de Atlas permanece pendiente de autorización, diagnóstico sobre el destino y verificación de la ventana.
