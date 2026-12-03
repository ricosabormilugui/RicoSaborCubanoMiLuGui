# MIXSABOR · F05.3.1 · Simplificación de notificaciones por email

Diagnóstico del 3 de diciembre de 2026 sobre los disparadores de F05.3. Los números representan **correos distintos previstos por el código** para eventos que ocurren y destinatarios configurados. No son envíos de producción ni entregas verificadas. Cada recorrido de pedido se cuenta desde la creación salvo cuando se indica un incremento. Invitado y cliente registrado pueden recibir email si el pedido tiene dirección. Los avisos privados de la web requieren una cuenta vinculada y se contabilizan aparte.

## F05.3.2 · Política aplicada

El diagnóstico inferior conserva los recorridos observados antes de esta rectificación. La política vigente es la siguiente.

| Destinatario | Correos automáticos vigentes |
|---|---|
| Cliente | Bienvenida, recuperación de contraseña, pedido recibido con comprobante e instrucciones, pago confirmado, confirmación operativa independiente, listo para recoger, en reparto y cancelación automática o manual. La respuesta administrativa al contacto solo envía copia si se solicita. |
| Administración | Nuevo pedido y nuevo formulario de contacto. |
| Sin correo | Recordatorio, preparación, entregado, acuse al cliente del formulario, aviso administrativo de expiración y toda recuperación o regularización administrativa. Cupones y newsletter conservan su circuito manual. |

**Pago y confirmación.** En pedidos nuevos con pago pendiente, «Confirmar también el pedido» viene marcado junto al control de pago. Si se usa, pago y transición a confirmado se guardan en la misma transacción, con su aviso interno de estado y un único email de pago y pedido confirmados. Desmarcarlo conserva la operación separada. Si el pedido nunca llegó a confirmado, el email de pago solo acredita el pago. El aviso operativo se mantiene cuando la transición es verdaderamente independiente. Una confirmación combinada repetida no añade revisiones ni emails.

**Cola e historial.** Se elimina el disparador de recordatorios. El worker clasifica las intenciones antiguas retiradas en `pending` o `retry_pending` como `skipped`, con motivo `email-policy-retired`. Reconoce la entrega y la preparación legadas mediante la ocurrencia de entrega o el asunto original de estado. Revoca la reclamación y limpia el contenido de los omitidos. Conserva la fila, contador, historial de error y estados aceptados anteriores. El intento directo también aplica esta política. Se mantienen los índices, la idempotencia, los reintentos y las transacciones. Antes de validar una versión nueva con Resend, detener los emisores de la versión anterior. Los mensajes que ya salieron hacia Resend no pueden retirarse desde MIXSABOR.

| Recorrido validado | Cliente | Administración |
|---|---:|---:|
| Recogida con confirmación combinada | 3 | 1 |
| Domicilio con confirmación combinada | 3 | 1 |
| Impagado tras expiración | 2 | 1 |
| Contacto con respuesta por email | 1 | 1 |
| Recuperación administrativa y regularización | 0 por la rectificación | 0 |

El plazo Bizum/transferencia sigue en 120 minutos. El correo inicial sigue mostrando instrucciones y hora límite. El scheduler sigue expirando pedidos y libera las reservas existentes. Recuperar como pendiente no recrea recordatorios. Un evento posterior e independiente conserva sus avisos cuando procede.

**Validación.** 65 pruebas específicas con Resend simulado y MongoDB local aislado en réplica. Cubren ambos repartos de tres correos, el impagado, las confirmaciones concurrentes e independientes, el contacto, el barrido tras reinicio y las recuperaciones pendiente, pagada e histórica. Build Angular por el cambio del control administrativo y `git diff --check`. **PASS F05.3.2. GO F05.4 en QA autorizado** con buzón aislado, configuración de Render/Resend verificada y emisores antiguos detenidos. No se envió correo real ni se hizo despliegue.

## Matriz efectiva

| Evento | Cliente | Administración | Momento, condiciones y utilidad |
|---|---:|---:|---|
| Registro | 1 | 0 | Bienvenida de cuenta nueva, tras el commit y en el siguiente barrido disponible. No valida email. Sirve de acuse de alta. |
| Recuperación de contraseña | 0–1 | 0 | La petición elegible para una cuenta de cliente intenta un solo envío. Cuenta ausente o no elegible, cero. El HTTP 202 es genérico. Si falla, se revoca el token de esa petición. |
| Pedido recibido | 1 | 1 | Al guardar el pedido se registran ambos avisos. Primer intento tras el commit o por el barrido si el proceso se interrumpió. Cliente recibe referencia, artículos, importes, entrega e instrucciones de pago. Administración recibe el aviso operativo. |
| Pago pendiente | 0–1 por reserva | 0 | A mitad de la ventana si sigue elegible. Repite instrucciones y añade la fecha y hora del plazo; puede ayudar al cliente que no vio el correo inicial. |
| Pago confirmado | 0–1 por confirmación | 0 | Administración cambia el pago a `paid`. La interfaz activa el aviso al marcarlo y la API permite desactivarlo. Contiene referencia e importe. Guardar el mismo estado de pago no vuelve a enviar. |
| Pedido confirmado | 1 por transición | 0 | Cambio administrativo a `confirmado`, independiente del pago. Sirve si existe una aceptación operativa real. Puede resultar redundante cuando el operador confirma ambos de forma consecutiva. |
| En preparación | 0 | 0 | Aviso interno de la web cuando corresponda. |
| Listo para recoger | 1 por transición de recogida | 0 | Cambio a `listo` en recogida. Sirve para acudir a recoger. El mismo estado en domicilio no envía correo. |
| En reparto | 1 por transición | 0 | Cambio a `enviado`. El cliente sabe que debe estar disponible. |
| Entregado | 1 por pedido | 0 | Transición administrativa a `entregado` con validación de firma. Confirma la entrega; normalmente añade poco tras una entrega presencial. |
| Cancelación automática | 1 | 1 | Primer barrido que procesa una reserva vencida. Comunica el motivo de pago y avisa a administración. |
| Cancelación manual o anulación | 1 | 0 | Cambio operativo a `cancelado` o `anulado`, con motivo. Cambiar solo el estado del pago a cancelado o rechazado no genera este aviso. |
| Recuperación pendiente | 1 | 0 | Tras guardar el nuevo plazo, F02 encola un aviso de recuperación con instrucciones. La nueva ventana puede generar, además, su propio recordatorio ordinario. |
| Recuperación con pago verificado | 1 | 0 | Tras el commit de F02, aviso de recuperación con pago verificado. F02 no invoca los disparadores normales de pago, confirmación ni creación. |
| Regularización histórica ya entregada o incidencia | 0 | 0 | Sin comunicación automática por esa vía. La regularización se marca `not_required`. |
| Formulario de contacto | 1 | 1 | Tras guardar un contacto nuevo. Acuse al email facilitado y aviso operativo. Replays deduplicados. |
| Respuesta administrativa al contacto | 0–1 por respuesta | 0 | Al guardar la respuesta con envío de copia habilitado y email disponible. Es una respuesta útil al cliente. |
| Cupón, newsletter, verificación de cuenta o aviso de contraseña cambiada | 0 automáticos | 0 | Cupón se comparte manualmente, newsletter registra la suscripción, y contraseña cambiada tiene aviso interno. No hay un correo de verificación de cuenta. Campañas externas quedan fuera de esta auditoría. |

Después del commit, los disparadores con intento inmediato y el barrido pueden referirse al mismo registro. La reclamación y la clave idempotente impiden convertir esos dos caminos en dos correos para el mismo evento. En cambio, volver a `confirmado`, `listo` o `enviado` tras un estado distinto crea una nueva ocurrencia y puede repetir un texto casi idéntico. `entregado` usa una clave única por pedido.

## Secuencia de pago pendiente

1. **t₀, creación.** El checkout guarda el pago como pendiente. **Bizum y transferencia** usan ambos **120 minutos** en `Backend/src/config/order-rules.json`. El plazo se persiste como `paymentExpiresAt`. El método efectivo depende de qué medios de pago estén disponibles, pero el código no configura plazos distintos para ambos métodos. **Efectivo** no tiene esta reserva, recordatorio ni expiración automática por pago. Los pedidos que exigen pago anticipado siguen sus reglas vigentes.
2. **Desde el commit.** Al cliente se le puede enviar «Pedido recibido». Para pago anticipado pendiente, muestra la hora de vencimiento, avisa de cancelación automática, indica el concepto de pedido y muestra teléfono Bizum o titular e IBAN para transferencia. Si faltan datos del medio de pago, se muestra una alternativa de contacto. También separa los importes, artículos, descuentos y entrega.
3. **Desde t₀ + 60 min con la reserva actual.** El barrido puede registrar un recordatorio si no llegó el vencimiento, el pago permanece pendiente, el pedido sigue elegible y hay email. La fórmula es `inicio + (vencimiento − inicio) / 2`. La marca `paymentReminderDeadline` y la clave con vencimiento permiten **uno por reserva**, no uno por pedido de por vida.
4. **Cuándo se intenta.** El ciclo se ejecuta al arrancar y cada **120 s** por defecto. No hay sobrescritura numérica en el proceso ni en `Backend/.env` inspeccionados. `PAYMENT_EXPIRATION_SWEEP_MS` admite valores desde 60 000 ms, con fallback a 120 000. No se verificó el valor efectivo en Render. El ciclo primero expira reservas, después encola recordatorios y finalmente entrega los pendientes. Busca hasta 50 candidatos y el barrido de correo reclama hasta 20 registros. Con el sistema ocioso y el intervalo local, el primer intento debería quedar cerca del minuto 60–62. Carga, tiempo de ejecución, fallos o servicio detenido pueden retrasarlo o evitarlo. No existe una hora de entrega garantizada.
5. **Si se confirma el pago o se cancela.** Un recordatorio sin enviar pasa a omitido cuando el worker vuelve a comprobar elegibilidad antes del POST. El guard verifica vencimiento vigente, pago pendiente y pedido no cancelado, anulado o entregado. Un correo ya aceptado o una petición en tránsito no se puede retirar. La confirmación de pago puede generar un email. La expiración efectiva envía la cancelación al cliente y, en el código actual, a administración.
6. **Si se recupera como pendiente.** F02 persiste otro vencimiento desde la recuperación y hoy encola otro aviso de recuperación. El mismo mecanismo permite **otro recordatorio para el nuevo plazo**. Un recordatorio de la ventana anterior queda obsoleto porque su vencimiento no coincide. Por tanto, dos ventanas elegibles pueden producir dos recordatorios y no hay un tope global explícito frente a sucesivas recuperaciones.
7. **Al reiniciar.** Se recuperan registros pendientes en el siguiente ciclo, con la misma identidad. Una reserva ya vencida no genera un recordatorio de recuperación tardía. Si el recordatorio ya estaba encolado, se vuelve a comprobar antes de cualquier reintento.

**Volumen durante una reserva ordinaria.** Mientras sigue impagado, **un email inicial y cero o un recordatorio**, es decir, **1–2 emails de cobro/recepción**. La cancelación automática añade uno cuando la reserva ya terminó. No es un límite global de todos los correos del pedido. El controlador de estado puede disparar avisos operativos si administración mueve manualmente un impagado a confirmado, listo para recoger, enviado o entregado. Esos avisos no son recordatorios y los estados repetidos tras transiciones intermedias pueden ampliar el volumen.

**Estados técnicos.** Un correo lógico admite hasta **cuatro intentos** de Resend, con esperas mínimas de 1, 5 y 20 minutos tras fallos transitorios y respeto de `Retry-After` dentro de la ventana segura. Los cuatro intentos reutilizan payload y clave de idempotencia. `accepted` acredita un 2xx, y `delivered` requiere evidencia de aceptación por el servidor de correo receptor. El repositorio no confirma por sí solo esa entrega. [Idempotencia de Resend](https://resend.com/docs/dashboard/emails/idempotency-keys) · [Evento de entrega](https://resend.com/docs/webhooks/emails/delivered)

## Recorridos y volumen comparado

Escenarios habituales con email de cliente y buzón de administración disponibles. Las cifras no incluyen reintentos ni estados excepcionales repetidos. En filas de recuperación se muestra el incremento causado por la rectificación o su nuevo plazo, ya que el pasado no cambia. La propuesta principal supone **sin recordatorio** y **sin aviso administrativo de expiración**, ambas decisiones pendientes. La alternativa con recordatorio suma como máximo uno por pedido elegible.

| Recorrido | Ahora cliente / admin | Propuesto cliente / admin | Qué explica el cambio |
|---|---:|---:|---|
| Registro nuevo | 1 / 0 | 1 / 0 | Bienvenida. |
| Recuperación de contraseña elegible | 1 / 0 | 1 / 0 | Enlace de acceso. |
| Pagado y recogido, con ambos hitos administrativos | 4–5 / 1 | 3 / 1 | Hoy recibido → pago → confirmado → listo, más un quinto correo si se registra `entregado`. La secuencia propuesta es recibido → pago y confirmación → listo. |
| Pagado y entregado a domicilio, con ambos hitos administrativos | 5 / 1 | 3 / 1 | Hoy recibido → pago → confirmado → reparto → entregado. Se consolidan las confirmaciones y se retira el aviso de entrega. |
| Pendiente, antes de vencer | 1–2 / 1 | 1 / 1 | Inicial suficiente para informar del pago. Alternativa con recordatorio: 1–2 / 1. |
| Expiración automática | 2–3 / 2 | 2 / 1 | Inicial más cancelación al cliente. Alternativa con recordatorio: 2–3 / 1. |
| Cancelación manual de pedido aún impagado | 2–3 / 1 | 2 / 1 | Inicial y motivo. Puede haber un recordatorio previo si la cancelación ocurre después del punto medio. Si ya pasó por pago o estados operativos, se suman los avisos previos aplicables. |
| Recuperado como pendiente, dentro del nuevo plazo | +1–2 / +0 | +0 / +0 | Hoy correo de rectificación más posible recordatorio. Si se aprueba el tope de uno global, puede llegar un recordatorio ordinario solo si nunca se encoló el del primer plazo. |
| Recuperado como pendiente que vuelve a vencer | +2–3 / +1 | +1 / +0 | La nueva expiración sigue siendo un evento real para el cliente. No se notifica la rectificación. |
| Recuperado con pago verificado | +1 / +0 | +0 / +0 | Una rectificación interna. Si después queda listo o sale en reparto mediante una operación legítima e independiente, sí se envía ese aviso. |
| Regularización histórica de pedido entregado | +0 / +0 | +0 / +0 | Se mantiene silenciosa. |
| Contacto con respuesta enviada | 2 / 1 | 1 / 1 | Se retira el acuse y se conserva la respuesta de administración. Sin activar envío de respuesta: 1 / 1 → 0 / 1. |

Para recogida y domicilio con las cinco comunicaciones de la secuencia completa, la propuesta baja de **5 a 3 al cliente (40 %)** y de **6 a 4 en ambos canales (33 %)**. En un flujo de recogida que hoy omite registrar la entrega, pasa de **4 a 3 al cliente (25 %)**. En impagados que llegan a recibir recordatorio, la expiración pasa de **3 / 2 a 2 / 1**. Sin recordatorio previo, el cliente se queda en dos y el buzón administrativo pasa de dos a uno. Son estimaciones por escenario, sin extrapolación a producción ni estimación global sin distribución de pedidos y transiciones.

## Política propuesta para aprobación

| Destinatario | Mantener | Suprimir o consolidar |
|---|---|---|
| Cliente | Bienvenida, recuperación de contraseña, pedido recibido, confirmación de pago, listo para recoger, reparto, cancelaciones automática y manual y respuesta administrativa solicitada | Suprimir preparación, entregado, recuperación administrativa en todas las modalidades, regularización histórica y acuse de contacto. Consolidar pago y confirmación si se hacen juntos. Mantener confirmación operativa independiente solo si comunica una aceptación real todavía no notificada, por ejemplo, un pedido en efectivo cuyo primer aviso solo confirmó recepción. |
| Administración | Nuevo pedido y nuevo formulario de contacto | Propuesta de suprimir correo por expiración si la revisión de cancelados cubre el seguimiento. Sin correo de cancelación manual, pago, cambios de estado, entrega, recuperación, registro y cupones. |
| Comercial | Cupones comunicados manualmente y campañas manuales autorizadas | Sin automatismos nuevos. |

La recuperación administrativa **no debe generar correo**, decisión funcional ya fijada. En la implementación posterior debe cubrir la intención en transacción y la vía posterior al commit, sin tocar avisos internos, trazabilidad ni permitir que F02 dispare indirectamente «recibido», «pago confirmado», «pedido confirmado» o «entregado». Los eventos de negocio independientes que ocurran después se evalúan normalmente. Si se vuelve a abrir un plazo sin enviar email por la rectificación, su comunicación puede hacerse por la web para una cuenta vinculada o mediante atención manual, cuando proceda.

**Decisiones pendientes**

1. **Recordatorio.** Recomiendo eliminarlo por defecto porque el email inicial ya da instrucciones y vencimiento, y la reserva normal dura dos horas. Si se conserva, limitarlo a **uno por pedido**, incluso tras recuperar una reserva, y mantener la comprobación de pago y plazo. El diagnóstico no aplica ninguna de las dos políticas.
2. **Aviso de expiración a administración.** Recomiendo retirarlo si administración revisa los pedidos cancelados como parte de su operación. Conservarlo si es un aviso imprescindible para detener preparación o atender incidencias.
3. **Confirmación consolidada.** Aprobar si se ofrece una acción explícita «confirmar pago y pedido» o si se aplica una regla para detectar la confirmación rutinaria sucesiva. Hoy la interfaz guarda pago y estado con acciones y endpoints distintos. El email consolidado debe indicar número, importe, resultado del pago y estado real del pedido. Un pago verificado no debe afirmar que la tienda confirmó la preparación o entrega si esa transición no ocurrió.

## Archivos previstos para una fase posterior

- [order-notification.service.js](../Backend/src/services/order-notification.service.js) y [orders.controller.js](../Backend/src/controllers/orders.controller.js) para la política de estados y la consolidación. [orders.repository.js](../Backend/src/repositories/orders.repository.js) y [order-expiration.job.js](../Backend/src/services/order-expiration.job.js) para el tope de recordatorio y el aviso administrativo según aprobación.
- [order-recovery.service.js](../Backend/src/services/order-recovery.service.js) para eliminar las dos vías de email de F02 y conservar su aviso interno. [contact.controller.js](../Backend/src/controllers/contact.controller.js) para retirar el acuse al cliente.
- [order-email.templates.js](../Backend/src/services/order-email.templates.js) solo si la confirmación aprobada requiere ajustar el texto. [admin-page.component.ts](../src/app/features/admin/admin-page.component.ts) y [admin-order.service.ts](../src/app/core/services/admin-order.service.ts) solo si se aprueba una acción combinada visible.
- [email-reliability.test.js](../Backend/test/email-reliability.test.js) para comprobar la secuencia, las omisiones y el replay con el mismo motor. La transición de política debe contemplar **intenciones antiguas todavía pendientes**. Revisar y omitir con trazabilidad las de recuperación, acuse, entrega y los demás eventos que se retiren. Para los estados genéricos, identificar inequívocamente la ocurrencia antes de omitirla. No borrar históricos ni modificar claves, índices, leasing, estados o reglas de reintento.

F05.3.1 se detiene en el diagnóstico. Solo se crea este documento, sin pruebas, builds, correos reales, cambios de código o datos ni inicio de F05.4.

## Cierre de notificaciones

La matriz definitiva queda aceptada. F05.4 verificó 18 entregas reales en QA con cero duplicados y cero errores. Se mantienen los 120 minutos de pago y los recorridos sin recordatorio ni correo por recuperación administrativa. [Cierre F05.4](MIXSABOR_F054_EMAIL_REAL_VALIDATION.md)
