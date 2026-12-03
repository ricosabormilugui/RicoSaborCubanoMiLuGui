# MIXSABOR — F05.4 · Validación real de emails

**3 de diciembre de 2026** · F05.4 funcionalmente aceptada por el usuario · Publicación manual sujeta a comprobaciones productivas pendientes.

## Configuración efectiva

- QA local en MongoDB 8.2, réplica efímera en loopback y base sintética `mixsabor_email_qa`. Se verificaron transacciones, creación y consulta de `email_deliveries` y los índices `_id_`, `email_delivery_due` y `email_delivery_entity`. Se usó un único proceso de prueba, sin iniciar el servidor normal ni conectar emisores externos a la réplica.
- `RESEND_API_KEY` y `NOTIFY_EMAIL_FROM` procedieron de la configuración local. La API respondió HTTP 200 y confirmó el dominio en estado `verified`. `NOTIFY_EMAIL_TO` se sustituyó en memoria por una dirección sintética para el rol administrativo. Con `APP_ENV=staging` se comprobó antes de cada POST que solo se usaba `STAGING_EMAIL_TO`, sin CC ni CCO.
- Destino de los 18 mensajes, incluidos los de rol Administración: **ricosabormilugui@gmail.com**. La validación no dependió de Render QA. Los valores efectivos y emisores de Render siguen pendientes de comprobación.

## Recorridos y evidencia

**18 envíos reales, 18 aceptados y 18 entregados al servidor receptor** según la consulta individual de cada ID en Resend. Cada ID corresponde a una única intención aceptada con un intento. **Cero duplicados y cero errores de proveedor**. Todos los asuntos se registraron con el prefijo `[STAGING]`.

| Evento | Rol | Asunto | ID Resend | Aceptación | Entrega |
|---|---|---|---|---|---|
| Nuevo contacto | Administración | [STAGING] Nueva solicitud de contacto | 01a23d81-59b9-76d9-82a7-4ba39072f059 | HTTP 200 | delivered |
| Respuesta al contacto | Cliente | [STAGING] Respuesta a tu solicitud · MIXSABOR | 01a23d81-5d24-76f8-b796-d7307ef9ef1b | HTTP 200 | delivered |
| Bienvenida | Cliente | [STAGING] Bienvenido a MIXSABOR | 01a23d81-614a-7b7f-ac29-0b506f3d6572 | HTTP 200 | delivered |
| Recogida · nuevo pedido | Administración | [STAGING] MIXSABOR · Nuevo pedido #pickup | 01a23d81-6491-70eb-b0af-b81e0cd6e816 | HTTP 200 | delivered |
| Recogida · recibido | Cliente | [STAGING] MIXSABOR · Pedido recibido #pickup | 01a23d81-67d7-7ee1-9a6f-851e26d8770f | HTTP 200 | delivered |
| Recogida · pago y pedido | Cliente | [STAGING] Pago y pedido confirmados · Pedido #pickup | 01a23d81-6b3d-707a-b058-181d37f05f49 | HTTP 200 | delivered |
| Recogida · listo | Cliente | [STAGING] MIXSABOR · Tu pedido #pickup está listo | 01a23d81-6e8e-755c-9178-48a0ce76ce29 | HTTP 200 | delivered |
| Domicilio · nuevo pedido | Administración | [STAGING] MIXSABOR · Nuevo pedido #delivery | 01a23d81-71d7-7c36-b694-b8600b7d1fd4 | HTTP 200 | delivered |
| Domicilio · recibido | Cliente | [STAGING] MIXSABOR · Pedido recibido #delivery | 01a23d81-752c-765d-a49e-2ba241320060 | HTTP 200 | delivered |
| Domicilio · pago y pedido | Cliente | [STAGING] Pago y pedido confirmados · Pedido #delivery | 01a23d81-7875-7b06-9116-d1a13323ed5b | HTTP 200 | delivered |
| Domicilio · en reparto | Cliente | [STAGING] MIXSABOR · Tu pedido #delivery está en camino | 01a23d81-7bc1-739f-83dd-9b2add04e7c5 | HTTP 200 | delivered |
| Impagado · nuevo pedido | Administración | [STAGING] MIXSABOR · Nuevo pedido #expired | 01a23d81-7f00-76e1-b484-4852ea7d99fa | HTTP 200 | delivered |
| Impagado · recibido | Cliente | [STAGING] MIXSABOR · Pedido recibido #expired | 01a23d81-824c-7334-827b-997f1fd72a9b | HTTP 200 | delivered |
| Impagado · expiración | Cliente | [STAGING] MIXSABOR · Tu pedido #expired ha sido cancelado | 01a23d81-859c-7f03-886e-523e3ab75377 | HTTP 200 | delivered |
| Pago independiente | Cliente | [STAGING] Pago confirmado · Pedido #independent | 01a23d81-88e6-7216-a208-a1a6c479079b | HTTP 200 | delivered |
| Confirmación operativa posterior | Cliente | [STAGING] MIXSABOR · Tu pedido #independent está confirmado | 01a23d81-8c3f-7bde-87b4-dfa7fe19c243 | HTTP 200 | delivered |
| Cancelación manual | Cliente | [STAGING] MIXSABOR · Tu pedido #manual ha sido cancelado | 01a23d81-8f89-703e-8214-c4853ab28120 | HTTP 200 | delivered |
| Recuperación de contraseña | Cliente | [STAGING] Restablece tu contraseña · MIXSABOR | 01a23d81-92f0-75f1-875f-17fa133c0558 | HTTP 200 | delivered |

Recogida y domicilio dieron **3 al cliente y 1 a administración** por recorrido. Impagado dio **2 y 1**. Contacto con respuesta dio **1 y 1**. Bienvenida, recuperación de contraseña y cancelación manual dieron **1 cada uno**. La confirmación de pago independiente y la confirmación operativa posterior dieron **1 cada una**, sobre un pedido sintético ya existente. Los tres recorridos de pedido usaron el servicio real de correo e intenciones transaccionales con pedidos sintéticos insertados por el arnés.

## Comprobaciones acotadas

- Dos comprobaciones del arnés de QA pasaron en la ejecución real. Las confirmaciones concurrentes produjeron una sola intención por operación. Se repitieron el disparador de contacto, la expiración y el barrido sobre la misma base sin agregar envíos.
- Recuperación pendiente, pagada e histórica generaron cero correos. Preparación y entrega generaron cero. Seis intenciones retiradas quedaron en `skipped/email-policy-retired` después del barrido. El registro histórico aceptado conservó su estado e ID. El pedido pendiente y la recuperación pendiente tampoco generaron recordatorios.
- Resend permitió comprobar el HTML de los comprobantes, con identidad MIXSABOR, tarta sintética, importe, indicación de Bizum y enlaces. El restablecimiento incluía un enlace de QA. Los pedidos de la pasada no tenían un descuento aplicado. El usuario confirmó la recepción y el renderizado de los correos al cliente en Gmail. Queda sin verificar un comprobante real con descuento.
- Sin cambios funcionales, sin reenvíos y sin operaciones productivas.

## F05.4.1 · Destinatarios administrativos

- **Local:** `NOTIFY_EMAIL_TO=ventas@milugui.com` en `Backend/.env`. Los únicos disparadores administrativos automáticos de la matriz son `order.created` y `contact.received`. Ambos leen esa variable y, si está ausente, registran `email-configuration` sin destinatario alternativo.
- **Render:** `render.yaml` declara `NOTIFY_EMAIL_TO` con `sync: false`. El valor efectivo queda sin verificar en esta sesión. El valor objetivo de producción es `ventas@milugui.com`.
- **F05.4:** la prueba asignó `admin@example.test` al rol administrativo en memoria. Con `APP_ENV=staging`, `STAGING_EMAIL_TO` sustituyó el destino real y el `Reply-To` por `ricosabormilugui@gmail.com`. Los cuatro IDs administrativos de la tabla coinciden con el registro `email_deliveries` (`accepted`, un intento cada uno) y con las consultas de Resend (`delivered` a Gmail). El registro guarda el hash del destinatario lógico, no su dirección en claro. Para el destino efectivo de esos envíos, la evidencia es el campo `to` devuelto por Resend.
- **Cabeceras:** `NOTIFY_EMAIL_FROM` es el remitente, configurado localmente como `pedidos@milugui.com`. `NOTIFY_EMAIL_TO` determina quién recibe el aviso administrativo fuera de staging. `Reply-To` indica a quién va una respuesta: fuera de staging es el correo del cliente en los avisos de pedido y contacto, cuando está disponible.
- **Resultado:** destinatario QA y entrega al servidor confirmados para los cuatro correos administrativos. El usuario confirmó recepción y visualización en Gmail de los correos al cliente. La recepción directa en `ventas@milugui.com` permanece sin validar. La ausencia de avisos F05.4 allí se explica por la redirección deliberada de QA. No se requiere corrección local ni de código. Si el valor productivo difiere, basta ajustar `NOTIFY_EMAIL_TO` en Render tras autorización. F05.4.1 no realizó envíos.

## Comportamiento definitivo

Cliente y administración tienen intenciones independientes y trazables. Su persistencia es atómica con las operaciones que las originan. La idempotencia y los reintentos técnicos seguros evitan duplicidades, y los estados diferencian fallos, aceptación y entrega para evitar falsos positivos. La confirmación de pago y pedido se combina cuando pertenece a una misma operación. Se mantienen el plazo de pago de 120 minutos y la expiración automática. Se retiran los recordatorios de pago y los avisos derivados de la recuperación administrativa.

## Operaciones productivas pendientes

1. Verificar en Render los valores efectivos de `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM` y `NOTIFY_EMAIL_TO`, el dominio y los permisos de la clave. Comprobar `APP_ENV=production` y la ausencia de redirección activa mediante `STAGING_EMAIL_TO`. Confirmar la recepción directa de avisos de nuevo pedido y nuevo contacto en `ventas@milugui.com`. En Atlas, comprobar transacciones y permisos para inicializar `email_deliveries` y sus índices. La persistencia es aditiva y no requiere backfill de correos históricos.
2. Inventariar versiones y schedulers activos. Coordinar el corte para retirar los emisores antiguos antes de habilitar los nuevos. Conservar los registros históricos y verificar que el barrido vigente suprima las intenciones comerciales retiradas antes de cualquier reintento.
3. Si se requiere rollback, pausar los emisores afectados y conciliar los estados pendientes o ambiguos contra los IDs de Resend. Conservar la colección, las claves de idempotencia y las supresiones. Reanudar solo con un emisor compatible. No reencolar correos aceptados ni volver a habilitar emisores que ignoren las supresiones.
