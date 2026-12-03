# MIXSABOR · F02 · Recuperación administrativa de pedidos expirados

## Estados y evidencias

| Operación | Pedido | Pago | Inventario y cupón |
| --- | --- | --- | --- |
| Expiración programada | `cancelado` | `cancelled` | Stock liberado y redención reservada liberada. |
| Recuperación con pago verificado | `confirmado` | `paid` | Reserva stock si puede acreditarse y consumirse sin discrepancia. La redención original se consume, con excepción auditada cuando procede. |
| Rectificación de un pedido ya entregado | `entregado` | `paid` | Actualiza los contadores una sola vez. Conserva stock sin ajustes automáticos y consume la redención original cuando existe. |
| Recuperación pendiente | `nuevo` | `pending` | Stock y cupón reservados. Nuevo `paymentExpiresAt` según el plazo vigente y el medio de pago original habilitado. |
| Incidencia | Conserva `cancelado` | Conserva `cancelled` | Registra referencia y evidencia administrativa. Stock, reservas, contadores y redenciones quedan intactos. |

La recuperación exige expiración y liberación verificables, vencimiento anterior o igual a la liberación y ausencia de evidencia de pago confirmado en el pedido cancelado. Para casos históricos sin motivo, exige pago cancelado, timestamps concordantes, autor `scheduler` y la anotación exacta de expiración en el último estado. Las cancelaciones manuales y los históricos ambiguos quedan para revisión. No existe una ventana de recuperación adicional y no se ejecuta backfill.

Cada intento queda acotado al timestamp de liberación consultado. Una segunda expiración origina otro episodio y exige una nueva consulta. Los cambios ordinarios de estado o pago no sustituyen esta transición en expiraciones acreditadas.

## Disponibilidad, preparación y precio

La recuperación conserva la fecha, la franja, la modalidad, la dirección y el coste de envío originales. El plazo mínimo de preparación se aplica al realizar un pedido nuevo. Con pago verificado no se vuelven a aplicar el calendario ni la disponibilidad de franjas actuales. Sin pago verificado, la franja debe seguir siendo válida y no haber empezado; también se comprueban el stock y el medio de pago.

Para un pedido pagado que aún debe prepararse, la operación reserva stock cuando puede hacerlo de forma coherente. Si no puede, registra la discrepancia en el evento y deja las existencias intactas. Si ya fue entregado, la regularización no modifica existencias: la entrega previa no prueba si el movimiento de stock ya se contabilizó. El evento registra el motivo, la discrepancia si se detectó y la evidencia histórica de liberación. Una cancelación posterior no repone unidades que esta recuperación nunca reservó. En ambos casos se restituye una sola vez la participación del pedido en los contadores del cliente.

Las nuevas expiraciones registran las cantidades efectivamente restituidas por producto. Si la política de control de stock cambió desde entonces, la recuperación pendiente queda bloqueada y la pagada registra la diferencia. Los históricos con liberación concordante y sin desglose por línea se comprueban con inventario vigente y las líneas conservadas.

Número de pedido, líneas, cantidades, precios, personalizaciones, descuento, envío e importe contractual permanecen. La comprobación de elegibilidad del cupón usa las líneas con sus importes históricos y los criterios vigentes. No sustituye el snapshot económico ni genera un cobro.

## Contrato administrativo y auditoría

- `GET /api/admin/orders/:orderId/recovery` consulta elegibilidad, situación de inventario, franja para el modo pendiente, plazo posible, estado del cupón y actuaciones recientes.
- `POST /api/admin/orders/:orderId/recovery` requiere rol administrativo, `Idempotency-Key`, `mode` (`paid`, `pending`, `incident`), `epoch` devuelto por la consulta y `reason`. La API rechaza cambios de fecha o franja. Los modos `paid` e `incident` exigen `paymentVerified: true` y referencia verificable. La confirmación del pago es una declaración administrativa, sin llamada al proveedor. En modo `paid`, `alreadyDelivered: true` regulariza directamente como entregado.
- `allowCouponException: true` solo tiene efecto en modo `paid`. La excepción queda ligada al pedido, redención cuando existe, causa y evento. Se bloquean inconsistencias como una asignación original que falta o una redención que no coincide con el snapshot.
- Se devuelve 201 al crear la actuación y 200 al repetir la misma clave, operador y contenido. Los conflictos de estado, referencia, bloqueo o reutilización de clave se rechazan con 409. Una operación fallida revierte pagos, inventario, contadores, referencia, redenciones y evento.

`order_recovery_events` conserva el actor, motivo, importes indirectamente por el pedido y su snapshot, referencia, fecha, estados y evidencia anterior, cambios y comunicaciones. Su `_id_` único identifica pedido y clave. `order_recovery_payment_refs` utiliza la clave única `medio:referencia normalizada`. La misma referencia puede pasar de incidencia a recuperación del mismo pedido. Se rechaza su uso en otro pedido. El histórico previo carece de un registro general de referencias externas; la deduplicación cubre las referencias registradas por esta operación. Son dos colecciones MongoDB con su índice nativo. Su primera escritura corresponde a la futura operación autorizada, fuera de F02 local.

## Redenciones y PRIMER10

Para una redención gestionada debe existir el registro original `released`; la recuperación modifica ese registro perteneciente al mismo pedido. En modo pendiente se comprueban vigencia, cupos, elegibilidad y asignación vinculada. La operación pagada puede conservar un descuento cuyo cupón quedó indisponible mediante confirmación explícita. Los usos excepcionales gestionados cuentan como consumo real, aunque el total supere el límite comercial, y no liberan ni alteran consumos ajenos.

PRIMER10 sin redención general reutiliza los marcadores del cliente mientras sigue aplicable. Si se autoriza una excepción pagada se conserva el descuento y se registra por separado sin sobrescribir usos ajenos. El plan de migración de F01 reconoce ese consumo excepcional al reconciliar. Si existe redención gestionada de PRIMER10, se conserva su vinculación. La recuperación no activa ni vuelve a publicar la promoción.

## Incidencias, seguimiento y comunicaciones

Administración puede registrar una incidencia independiente si aún no procede efectuar la rectificación. La referencia se conserva para el seguimiento de la incidencia. No se realizan devoluciones automáticas. El panel conserva las actuaciones; el pedido activo vuelve al flujo existente de cliente, cocina y seguimiento según su estado.

Correo de cambio de estado y notificación privada salen tras el commit, con texto de recuperación y, en pendiente, el nuevo plazo. La adquisición persistente de la entrega evita que los reintentos vuelvan a enviar. Un resultado incierto o un fallo queda para revisión manual; no se repiten avisos indiscriminadamente. Las incidencias y las rectificaciones marcadas como ya entregadas no envían comunicaciones automáticas. Estas últimas entran directamente en `entregado` y quedan fuera de las tareas de cocina y entrega pendientes.

## Validación y reversión

Pruebas con MongoDB local desechable y datos sintéticos. Se cubren autorización, dos modos, segunda expiración, fechas anteriores, pago tardío, stock, datos históricos, precio congelado, redenciones normales y privadas, PRIMER10, vigencia y límites, concurrencia, rollback tras un fallo de contadores y notificaciones sin duplicación. Chrome verificó el panel a 1360 y 390 px con la API local. El correo externo se mantuvo sin credenciales durante la prueba visual.

Ante una incidencia de despliegue, dejar de ofrecer la acción y mantener accesible la auditoría. Conservar reservas, redenciones y referencias ya creadas. Los pedidos recuperados siguen el flujo ordinario de confirmación, cancelación o expiración. No deshacer una recuperación editando estados directamente ni limpiar colecciones de auditoría. Atlas y la activación del motor de cupones permanecen fuera del cambio.

Resultado final: 66 pruebas relacionadas aprobadas, build del frontend y `git diff --check` correctos. El build mantiene la advertencia preexistente de tamaño del CSS de administración de productos.

F02.1 se verificó con 12 pruebas relacionadas, el build y `git diff --check`. Los escenarios incluyen meses de antigüedad, franja iniciada, pago pendiente fuera de plazo, stock insuficiente, cupón caducado, regularización entregada y repetición del mismo intento.
