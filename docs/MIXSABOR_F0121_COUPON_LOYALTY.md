# MIXSABOR · F01.2.1 · Elegibilidad y fidelización

## Elegibilidad y asignación

`eligibility` admite `all`, `first`, `second`, `returning` y `specific`. El motor lee definiciones antiguas con `firstOrderOnly`. Primera compra exige cero pagos confirmados, segunda exige exactamente uno y recurrente exige al menos uno. Se deduplican evidencias por pedido entre pedidos e historial de pagos. La confirmación revalida compras ordinales y el bloqueo transaccional impide reservas simultáneas de la misma compra para una identidad coincidente. Un pago histórico sigue contando después de cancelar, devolver o borrar el pedido durante la operación del motor.

`assignmentMode` distingue disponibilidad general, alta manual y alta automática. Los clientes específicos requieren modalidad manual. La automática de primera compra es incompatible con recompensar una entrega pagada. Las demás automáticas se evalúan al alcanzar simultáneamente pago vigente y entrega, desde cualquiera de los dos cambios. Para segunda compra, esto equivale a entregar el único pedido pagado del cliente. Una cancelación o devolución invalida futuros canjes de recompensas ligadas al pedido original y conserva las redenciones ya registradas.

`coupon_assignments` conserva código, cliente, aliases canónicos, fuente, actor, fecha y caducidad individual. La clave determinista y la escritura transaccional evitan duplicados; la modalidad queda fija cuando existen asignaciones. Los días individuales se calculan desde el alta y se combinan con la vigencia global del cupón. Un alta repetida devuelve la asignación existente sin renovar su plazo. Las asignaciones no ocupan cupo. Las redenciones mantienen reserva, consumo o liberación y guardan el identificador de asignación para contabilizar usos con la misma autorización.

## API y administración

- El CRUD de `/api/admin/coupons` acepta `eligibility`, `assignmentMode` y `assignmentDays`.
- `GET /api/admin/coupons/:code/assignments?after=ID` lista asignaciones y uso por estado. `POST /api/admin/coupons/:code/assignments` asigna a un `customerId` existente en modalidad manual.
- La ficha abre un modal con la identidad canónica y los datos de solo lectura. `GET /api/admin/customers/:id/coupons/options` devuelve cupones manuales y motivos de incompatibilidad. El POST existente revalida cliente, vigencia, elegibilidad, asignación previa y cupo. `GET /api/admin/customers/:id/coupons` actualiza solo la ficha afectada. La ficha distingue disponible, reservado, utilizado y caducado según la asignación y sus redenciones; la cotización verifica las condiciones del carrito. Se conserva el selector de clientes en Cupones. El mensaje personalizado se copia al portapapeles. La URL de WhatsApp abre el contacto sin incluir la clave.
- Para un cupón asignado, la cotización acepta `claimToken` y el pedido `couponClaimToken` cuando se requiere clave privada. Los invitados y las asignaciones manuales deben presentar esta clave junto con una identidad coincidente. El usuario autenticado vinculado al pedido original puede canjear su asignación automática sin clave. La clave nunca se incluye en el pedido, snapshot o respuesta pública. La autorización del cliente para recibir publicidad es independiente.
- Ejemplo sintético `VOLVER5`: `value: 500` puntos básicos, `eligibility: second`, `maxUsesPerCustomer: 1` y modalidad manual o automática. El envío queda fuera del cálculo.

## Retirada coordinada de PRIMER10

1. Desde F01.4, la promoción queda retirada para pedidos nuevos con cualquier estado del motor. El newsletter deja de dar de alta cupones. El banner de regalo es un mensaje independiente y se mantiene.
2. En la futura ventana coordinada, pausar altas y cambios de pedidos en todas las instancias. Diagnosticar y reconciliar fuentes históricas como documenta F01.1, preparar índices de asignaciones y registrar las redenciones heredadas con la función de staging actualizada. El catálogo queda archivado para consulta. Resolver casos ambiguos antes de cambiar el flag.
3. Activar todas las instancias de forma coordinada tras las verificaciones de compra de F01.3. El motor general rechaza nuevas reservas con el código retirado. Las reservas importadas pueden confirmarse o liberarse y conservan sus importes contratados. Los pedidos y marcadores anteriores mantienen sus campos históricos.
4. Si hay que revertir antes de cursar tráfico, usar la reversión de staging de F01.1. Si ya hay actividad, pausar admisiones y reconciliar antes de revertir. Nunca alternar motores con pedidos en curso. F01.4 elimina el uso comercial legacy. Se conservan el lector histórico, la liquidación de sus reservas, la migración y el contrato de recuperación F02/F02.1.

## Validación y dependencias

Pruebas con MongoDB local desechable y datos sintéticos. Se cubren elegibilidad ordinal, clientes recurrentes, concurrencia, asignación manual y automática, permisos, clave de reclamación, caducidad, pedidos impagados y cancelados, revocación y estados de redención. También se ensayan el archivado y la resolución de reservas pendientes de PRIMER10.

F01.3 implementará entrada y persistencia temporal segura de la clave personal, cotización del carrito y checkout, presentación de asignaciones al cliente y preparación de la activación. La verificación de cuenta o recuperación de claves debe mantener el nivel de autorización actual. No se conectó Atlas ni se desplegó la campaña.

Chrome verificó el panel a 1360 y 390 px, incluida la vista de asignaciones, la selección automática de modalidad manual para clientes específicos, el error de API al intentar duplicar PRIMER10 y la ausencia de desplazamiento horizontal. Pasaron 56 pruebas relacionadas, el build y `git diff --check`. El build conserva la advertencia existente de presupuesto CSS de administración de productos.
