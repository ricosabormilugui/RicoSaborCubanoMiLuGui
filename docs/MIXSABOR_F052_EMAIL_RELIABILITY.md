# MIXSABOR · F05.2 · Fiabilidad del correo

## Correcciones y evidencia

F05.1 demostró tres problemas. El correo inicial de pedido dependía de que Resend aceptara el de administración primero. Los cambios de estado podían informar `sent:true` sin destinatario. El contacto registraba una fecha de reintento sin un proceso que la consumiera. F05.2 separa los dos destinatarios de pedido, registra omisiones explícitas y procesa reintentos de contacto y del resto de correo transaccional apto.

La muestra histórica de Resend de F05.1 contiene un duplicado al mismo cliente. No se pudo atribuir a una versión del backend, un replay o un intento concreto. El camino de creación vigente ya salta la notificación en el replay del pedido. La nueva protección también actúa al nivel del correo, del destinatario y del proveedor.

## Estados y compatibilidad

Cada envío se registra en `email_deliveries`. Guarda tipo de evento, entidad (pedido, contacto o usuario), ocurrencia, rol, hash del destinatario, fechas, contador de intentos, ID de Resend cuando existe y último error sanitizado. Los mensajes reintentables conservan temporalmente el payload original para repetir exactamente la misma solicitud. El payload se retira al alcanzar un estado terminal.

| Estado | Significado |
|---|---|
| `pending` | Intento listo o reclamado temporalmente por un proceso. |
| `skipped` | Sin destinatario, sin configuración suficiente o acción deliberadamente omitida. No se hizo una solicitud a Resend. |
| `accepted` | Resend respondió 2xx. Se guarda el ID si está disponible. |
| `delivered` | Reservado a evidencia verificable del servidor receptor. La aplicación no produce este estado porque aún no recibe eventos de entrega. |
| `failed` | Fallo permanente, límite alcanzado o ventana segura agotada. El último error de intento queda separado. |
| `retry_pending` | Fallo temporal con próxima fecha de intento. |

En las respuestas existentes, `sent` significa aceptación del proveedor y sigue disponible para consumidores anteriores. La creación de pedido añade resultados por rol y no muestra al cliente una advertencia de su email si este ya fue aceptado y solo falló el de administración. Los replays pueden consultar el registro actualizado y conservan el historial anterior como respaldo. La notificación de cuenta o pedido que se ve dentro de MIXSABOR es un canal distinto. En F02, el estado general de las comunicaciones puede quedar en revisión mientras el registro de correo conserva su resultado por separado.

## Idempotencia y reintentos

- El ID único de Mongo y la cabecera `Idempotency-Key` de Resend identifican el evento, la entidad, la ocurrencia y el destinatario. La creación usa el ID de pedido, los estados usan la revisión de historial, el pago usa la confirmación persistida y F02 usa su ID de evento. Duplicados y replays comparten clave. Las transiciones posteriores tienen una ocurrencia propia.
- El contacto entrante usa el ID de contacto. La respuesta administrativa primero se guarda. Una clave estable opcional evita duplicados explícitos y se rechaza su reutilización con otro contenido. Para clientes API sin esa cabecera, una respuesta idéntica (mismo texto, opción de envío y contacto) en dos minutos se trata como replay. Una cabecera nueva permite una repetición legítima dentro de ese intervalo.
- Se reutiliza el ciclo de mantenimiento del servidor que también ejecuta la expiración de pagos. La reclamación atómica de cada registro evita dos emisores simultáneos. El permiso de envío vence a los dos minutos si el proceso se interrumpe. Un intento recuperado usa el mismo payload y clave. La ventana local es de 23 horas frente a las 24 horas documentadas por Resend.
- Se permiten hasta cuatro intentos en total, con esperas mínimas de 1, 5 y 20 minutos y respeto de `Retry-After` dentro de la ventana. Son temporales la red, timeout, 408, 429, 5xx y el 409 específico de una solicitud idempotente concurrente. Los demás 4xx terminan el intento. Reiniciar después de la ventana segura no genera otro envío.
- El restablecimiento de contraseña usa una única llamada por token y conserva la revocación del token cuando falla el envío. El enlace sensible no se guarda en la cola y no se reintenta en segundo plano.
- Límite del flujo actual. La persistencia del pedido o contacto y la inserción del registro de correo son pasos separados. Si el proceso cae antes de insertar dicho registro, un intento que todavía no existe no se puede recuperar desde la cola. Los registros ya insertados sobreviven al reinicio. En F02, un replay también puede reclamar una comunicación que quedó en curso antes de terminar. No se reenvían correos históricos automáticamente.

[Idempotencia de Resend](https://resend.com/docs/dashboard/emails/idempotency-keys) · [Respuesta de Enviar email](https://resend.com/docs/api-reference/emails/send-email)

## Configuración y persistencia

| Variable | Finalidad |
|---|---|
| `RESEND_API_KEY` | Autenticación Bearer hacia Resend. |
| `NOTIFY_EMAIL_FROM` | Remitente, con dominio autorizado por Resend. |
| `NOTIFY_EMAIL_TO` | Buzón operativo para pedidos y contactos entrantes. |

Las tres variables están presentes en `Backend/.env`. Las evidencias de solo lectura de F05.1 verificaron el dominio del remitente y dos entregas al buzón administrativo configurado localmente. Render declara las tres variables con `sync: false`. Queda pendiente comprobar los valores efectivos y correlacionar el duplicado con logs de Render o Resend. En staging, `STAGING_EMAIL_TO` conserva la redirección a QA y las protecciones anteriores.

La persistencia es aditiva. `email_deliveries` usa el índice único de `_id` y los índices de consulta `email_delivery_due` (`state,nextAttemptAt`) y `email_delivery_entity` (`event,entityId`). El backend los prepara automáticamente al iniciar el barrido o utilizar el registro. Antes de un despliegue autorizado, comprobar en staging los permisos de crear colección e índices. No hace falta migrar registros anteriores ni ejecutar backfill. Estas operaciones solo se verificaron en una base MongoDB desechable local.

## Validación

`RUN_LOCAL_EMAIL_MONGO=1 node --test Backend/test/email-reliability.test.js Backend/test/order-idempotency-transactions.test.js Backend/test/password-recovery.test.js Backend/test/order-email.templates.test.js` · **76 pruebas aprobadas**. Los transportes fueron simulados. Cubren independencia de ambos destinatarios, omisiones, clasificación de Resend, timeout, concurrencia, reinicio dentro de la ventana, vencimiento, límite de intentos, contacto entrante y respuesta, recuperación F02 y persistencia de pedido ante fallo del correo. `git diff --check` correcto.

No se ejecutó build de frontend, no se enviaron correos reales y no se hicieron cambios en Atlas, Render o la configuración. Los flujos que F05.1 catalogó como no implementados quedan fuera de esta fase.

## Cierre de notificaciones

F05.4 confirmó en QA la independencia entre cliente y administración, la persistencia atómica de las intenciones, la idempotencia y las transiciones de envío sin falsos positivos. Se conservan los reintentos técnicos seguros y la trazabilidad por destinatario. [Cierre F05.4](MIXSABOR_F054_EMAIL_REAL_VALIDATION.md)
