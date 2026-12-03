# MIXSABOR · F01.1 · Motor de cupones

## Arquitectura

El motor reutiliza el pricing canónico, la resolución de clientes guest/usuario por cuenta, email y teléfono, la transacción de pedido y la clave idempotente. El catálogo y las reglas de MiTiendaPerso sirvieron de referencia. Los límites y el ciclo de vida se implementan en MongoDB con las transacciones de MIXSABOR. Las cotizaciones son orientativas y la creación reevalúa las condiciones. La reserva actualiza la revisión del cupón para que cambios administrativos concurrentes provoquen un reintento sobre reglas vigentes.

`COUPON_ENGINE_ENABLED` permanece apagado por defecto. Con el flag apagado continúa el flujo histórico de PRIMER10. Los endpoints administrativos preparan catálogo bajo el control de acceso existente. La API de cotización general y la aplicación de nuevos códigos requieren el flag y la preparación de MongoDB. Activación prevista tras F01.3, con el mismo valor del flag en todas las instancias.

## Persistencia y concurrencia

| Colección | Clave y contenido |
| --- | --- |
| `coupons` | `_id` es el código normalizado e inmutable, único por índice nativo. Configuración de cupón, vigencia ISO UTC, estado y revisión de reserva. |
| `coupon_redemptions` | `_id` es el identificador de pedido, único por índice nativo. Código, aliases privados, estado y snapshot. Índices auxiliares código/estado/aliases y aliases/estado. |
| `coupon_paid_history` | Un registro por pedido con aliases indexados. Conserva evidencia de primer pago ante cancelación, devolución o eliminación de pedido durante el funcionamiento del motor. También se consulta el historial de pedidos existente. |
| `coupon_lifecycle` | Documento `checkout` preparado por migración. La escritura transaccional serializa reservas, confirmaciones y cancelaciones, cubriendo carreras entre distintos códigos y aliases para primer pedido. |

Las creaciones canónicas autorizan el descuento y guardan pedido, inventario, cliente, notificaciones persistentes y redención en la misma transacción. El coste de la serialización global debe medirse con tráfico representativo antes de activar. Una reserva de primer pedido bloquea otras reservas de primer pedido de la misma identidad. Un pedido pendiente sin esa reserva no equivale a un primer pago. Si otro pedido se confirma mientras existe una reserva de primer pedido, una confirmación posterior sobre esa reserva devuelve conflicto para revisión administrativa.

## API y cálculo

| Operación | Contrato |
| --- | --- |
| `GET /api/admin/coupons?after=CODIGO` | Admin. Devuelve `items` y `nextCursor`. |
| `POST /api/admin/coupons` | Admin. Crea y devuelve 201. Código duplicado devuelve 409. PRIMER10 se incorpora mediante reconciliación. |
| `PUT /api/admin/coupons/:code` | Admin. Sustituye condiciones de un código activo o desactivado; 404 para inexistente o archivado. |
| `DELETE /api/admin/coupons/:code` | Admin. Archiva y desactiva; 204 si existe y puede archivarse. El código queda reservado. |
| `POST /api/coupons/validate` | Flag activo y auth opcional. Recibe `code`, `items` e identidad de contacto `email` y/o `phone`. Devuelve snapshot de cálculo. Límite de peticiones por IP. |
| `POST /api/orders` | Conserva `couponCode`, totales e idempotencia. Cuando aplica el motor, añade `coupon.snapshot` en la respuesta y `couponSnapshot` persistido. |

La definición acepta `type` (`percent` o `fixed`), `value` entero (puntos básicos para porcentaje, céntimos para fijo), `enabled`, `startsAt`, `endsAt`, `minimumSubtotalCents`, `maxUses`, `maxUsesPerCustomer`, `firstOrderOnly`, `allowSaleItems`, `productIds` y `categories`. Los arreglos vacíos no restringen. Si ambos tienen valores se aplica intersección, con coincidencia por producto base para todas sus configuraciones. La API de productos administra el indicador explícito `onSale`; los productos históricos sin indicador se consideran regulares. Antes de activar la exclusión de ofertas, confirmar que los productos pertinentes estén marcados.

El inicio es inclusivo y el fin exclusivo. Se suman precios unitarios canónicos en céntimos por cantidad, con tamaños, variantes y extras ya incorporados al precio unitario. El mínimo se evalúa sobre las líneas elegibles. El porcentaje se redondea una vez al céntimo, con empate hacia arriba, y el descuento se limita a la base. El cliente no aporta precios de cálculo. Se preservan cotización y umbrales de envío y tratamiento fiscal existente. Snapshot con `code`, `type`, `value`, `eligibleCents`, `discountCents`, `firstOrderOnly`.

## Ciclo de vida y PRIMER10

- `reserved` cuenta para ambos límites desde el alta del pedido pendiente.
- `consumed` sustituye a `reserved` al confirmar el pago, bajo la misma transacción. Cancelación posterior o devolución conservan el estado.
- `released` sustituye a `reserved` al cancelar, vencer o eliminar un pedido impagado y devuelve el cupo. Las transiciones condicionan por estado previo e identificador.
- La reconciliación de PRIMER10 importa registros de pedidos sin reescribirlos. Contrasta los marcadores históricos de clientes y preserva las reservas heredadas. Conflictos, históricos incompletos y colisiones entre aliases se reportan para decisión manual. El snapshot conserva el importe contratado, incluso tras editar el cupón.

## Preparación, dry-run y reversión

1. Ejecutar `node Backend/scripts/diagnose-primer10.js` apuntando primero a una base de pruebas autorizada. Es de solo lectura y muestra cantidades agregadas. Una discrepancia devuelve código de salida distinto de cero. Resolverla antes de preparar índices.
2. Durante una ventana sin escrituras de pedidos ni cambios de catálogo, volver a generar el plan sobre el destino aprobado. Aplicar `prepareCouponIndexes(db, plan)` y `stagePrimer10(db, plan, session)` en el entorno autorizado, este último dentro de `runMongoTransaction`. El staging inicial es idempotente y rechaza colisiones o filas incompatibles, sin sobrescribir clientes ni pedidos.
3. Antes de activar, `rollbackPrimer10Staging` revierte filas etiquetadas si la versión del documento de control sigue en cero. Los índices auxiliares vacíos pueden conservarse. Tras comenzar el tráfico, conservar redenciones e historial. Bloquear temporalmente nuevas admisiones y reconciliar los pedidos en vuelo antes de volver al flujo anterior. No alternar el flag entre instancias ni apagarlo con reservas PRIMER10 activas sin reconciliación.
4. La migración y el aprovisionamiento se probaron con un replica set local y datos sintéticos. No se conectó Atlas ni se modificaron sus colecciones o índices.

## Siguientes fases

- F01.2 puede consumir la API administrativa. Mostrar código inmutable, importe fijo o porcentaje, fechas con zona, archivado y error de duplicado. La vista heredada de clientes sigue leyendo sus marcadores históricos; para nuevos usos gestionados, consultar redenciones antes de usarla como fuente administrativa.
- F01.3 incorpora el contrato de cotización y sus errores al carrito y checkout existentes. Validar activación por entorno, correspondencia visual e identidad tras iniciar sesión, y medir bloqueos y tiempos bajo carga.
- F02 deberá readquirir por identificador de pedido, exigir una redención `released`, conservar el snapshot contractual y comprobar cupo e identidad en la misma transacción que inventario y pago. Ante conflicto se revierte íntegramente. La decisión sobre excepciones para códigos archivados o caducados pertenece a F02.

## Validación

Pruebas de cálculo, reconciliación, pricing, idempotencia, expiración, controlador y correos. La integración usa un MongoDB local desechable y comprueba CRUD protegido, código único, cotización sin consumo, checkout con precio canónico, idempotencia, límite por cliente, último uso concurrente, primer pedido concurrente, rollback, consumo y liberación. La prueba desactiva las credenciales de correo externo.
