# MIXSABOR · F05.3 · Notificaciones por email

## Matriz definitiva

| Evento | Cliente | Administración | Disparador y plantilla |
|---|---|---|---|
| Bienvenida | Sí, con email | — | Registro nuevo. Plantilla operativa de bienvenida. No verifica la dirección ni envía promociones. |
| Recuperación de contraseña | Sí, para cuenta elegible | — | Solicitud de restablecimiento. Plantilla existente, envío único sin conservar el enlace en la cola. |
| Recepción del pedido | Sí, con email | Sí, al buzón operativo | Creación persistida. Plantillas existentes por canal, con importes, descuentos, rellenos e instrucciones. |
| Recordatorio de pago | Sí, con email | — | Barrido de reservas pendientes, después de la mitad del plazo real y antes del vencimiento. Plantilla operativa con instrucciones y plazo original. |
| Confirmación de pago | Sí, con email y aviso habilitado | — | Transición administrativa a pagado. Plantilla de pago, separada del estado de elaboración. |
| Confirmación operativa | Sí, con email | — | Cambio independiente a `confirmado`. Plantilla de estado. Confirmar el pago por sí solo no dispara esta transición. |
| En preparación | — | — | El estado conserva su aviso interno de cuenta. |
| Listo para recoger | Sí, con email | — | Cambio a `listo` en pedido de recogida. Plantilla de estado. |
| En reparto | Sí, con email | — | Cambio a `enviado`. Plantilla de estado. |
| Entregado | Sí, con email | — | Transición administrativa legítima a `entregado`, con la validación de firma existente. Un email de entrega por pedido. |
| Cancelación automática | Sí, con email | Sí, al buzón operativo | Expiración efectiva del plazo de pago. Plantilla de estado al cliente y aviso operativo a administración. |
| Cancelación manual o anulación | Sí, con email | — | Transición administrativa. Plantilla de estado con el motivo indicado o identificación de la decisión administrativa. |
| Recuperación administrativa | Sí, con email para recuperación operativa | — | F02, modo pago verificado o nuevo plazo. Plantilla de recuperación existente. Las incidencias y regularizaciones de pedidos ya entregados no generan correo. |
| Formulario de contacto | Acuse, si hay email | Aviso operativo | Contacto persistido. Acuse con plantilla operativa y notificación administrativa existente. |
| Respuesta al contacto | Sí, solo si administración pide enviar copia | — | Respuesta persistida. Texto existente y envío idempotente. |
| Cupones y newsletter | Comunicación manual existente | — | Sin envíos automáticos por asignación, altas o campañas. |

Se reutiliza el HTML adaptable, logotipo y pie de MIXSABOR. No se rediseñaron las plantillas existentes. El aviso de pago no afirma que el pedido esté preparado o confirmado, la cancelación automática indica vencimiento y ninguna plantilla promete devoluciones que el sistema no realizó. Los avisos de pedido nuevos y de estado mantienen los enlaces del pie común.

## Persistencia y reanudación

El pedido y las dos intenciones de correo se guardan mediante `commitOrderUnitOfWork` en la misma transacción. Registro, contacto, respuesta administrativa y transiciones con email escriben en la misma sesión de MongoDB que su operación de negocio, incluido el callback transaccional de anulación y expiración y el evento de recuperación de F02. El proveedor solo se invoca después del commit. Se preserva la advertencia de la API si falla el intento inmediato. Un rollback borra las intenciones junto con la operación, y un reinicio después del commit permite al barrido encontrar los pendientes aunque nadie repita la solicitud.

Se reutilizan `email_deliveries`, su `_id` único, los índices `email_delivery_due` y `email_delivery_entity`, la reclamación temporal y los límites de F05.2. No hay una segunda cola ni una colección nueva. El transportista conserva la misma clave y payload de Resend por evento, entidad, ocurrencia y destinatario. Los intentos nunca ejecutados quedan pendientes para el siguiente arranque. La ventana segura de 23 horas para reintentos ambiguos se cuenta desde el primer intento, dentro de las 24 horas documentadas por Resend. [Idempotencia de Resend](https://resend.com/docs/dashboard/emails/idempotency-keys)

Los recordatorios usan `paymentReminderDeadline` como marca aditiva por reserva. Para un pedido recuperado que recibe un nuevo plazo se usa la fecha de recuperación como inicio de esa nueva reserva. El barrido usa el índice de pagos pendientes existente en pedidos y encola como máximo un aviso por vencimiento. Antes de cada POST, el worker vuelve a comprobar estado, confirmación y plazo vigentes. Un envío que ya salió hacia el proveedor no puede revocarse si el pago se confirma después de esa comprobación. Si el proceso permanece apagado hasta el vencimiento, ya no se envía el recordatorio.

Los emails y las notificaciones internas siguen separados. `accepted` acredita un 2xx del proveedor. La fase no añade un mecanismo de confirmación de entrega ni reenvía eventos históricos. La recuperación de contraseña mantiene el tratamiento especial de F05.2 para no guardar un token utilizable en MongoDB.

## Validación y configuración

- **78 pruebas relacionadas aprobadas**, con proveedor simulado y réplica desechable de MongoDB en loopback. Cubren rollback atómico, reinicio tras commit, destinatarios independientes, deduplicación, pago previo al reintento, expiración, cancelación, entrega, recuperación histórica sin email, bienvenida, acuse, respuesta de contacto y fallos temporales y permanentes.
- Comando de referencia: `RUN_LOCAL_EMAIL_MONGO=1 node --test Backend/test/email-reliability.test.js Backend/test/order-email.templates.test.js Backend/test/password-recovery.test.js Backend/test/order-idempotency-transactions.test.js`. `git diff --check` correcto.
- No se requieren variables nuevas ni migraciones de datos. En el entorno QA de Render debe confirmarse una réplica que admita transacciones y permisos sobre los índices existentes, además de `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM`, `NOTIFY_EMAIL_TO` y el buzón aislado `STAGING_EMAIL_TO`.
- **PASS local. GO para una prueba real controlada y autorizada en QA** tras comprobar esa configuración. La entrega real y los valores efectivos de Render siguen pendientes. No se modificaron Atlas, variables productivas ni datos reales. No se realizó despliegue.

## Cierre de notificaciones

La matriz definitiva es la de F05.3.2. Se combinan pago y confirmación de pedido cuando ocurren en la misma operación. Se conservan el plazo de pago de 120 minutos y la expiración automática. Se retiran los recordatorios y los correos derivados de recuperaciones administrativas. [Cierre F05.4](MIXSABOR_F054_EMAIL_REAL_VALIDATION.md)
