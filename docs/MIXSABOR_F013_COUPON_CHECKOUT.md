# MIXSABOR · F01.3 · Integración comercial de cupones

## Carrito y checkout

Desde F03.1, `CouponEntryComponent` permite introducir, aplicar, comprobar y quitar el cupón únicamente en el carrito. Checkout muestra el código aplicado y su descuento en el desglose y conserva «Editar pedido» para volver al carrito. `CouponDraftService` conserva el código y la intención de aplicar dentro de la identidad actual. Al iniciar sesión puede adoptar el código del invitado e iniciar una cotización nueva. La comprobación está ligada a sesión, código, contacto, productos, configuraciones, cantidades y precios conocidos. Las solicitudes idénticas en curso se reutilizan; al cambiar el contexto se descartan sus importes y se abortan peticiones reemplazadas. Mientras la página está visible se comprueban de nuevo las condiciones al recuperar el foco y periódicamente. Si en checkout el cupón caduca o deja de ser válido, el resumen indica el motivo y el total queda pendiente hasta resolverlo. Si el descuento cambia, se avisa antes de confirmar.

El servidor devuelve subtotal canónico, base elegible y descuento en céntimos. La propuesta de precio excluye envío. En checkout se añade la cotización existente de recogida o entrega. La creación del pedido recalcula las líneas, envío y descuento. Si la cotización de cupón enviada ya no coincide con los importes canónicos, la API responde `COUPON_QUOTE_CHANGED` antes de reservar. La interfaz actualiza el resumen y exige una nueva confirmación. El resultado confirmado muestra el total y los importes del pedido guardado.

Un fallo de red o respuesta ambigua conserva en memoria los importes de la petición para reintentar el mismo intento. El backend consulta la idempotencia antes de cotizar o reservar de nuevo. La clave personal y los importes de precondición pueden omitirse en un replay del mismo pedido ya creado. No se utilizan para identificar el pedido en los fingerprints.

## Cupones privados

El backend distingue `COUPON_IDENTITY_REQUIRED` y `COUPON_CLAIM_REQUIRED`. El cliente solicita contacto o presenta un campo de clave solamente cuando recibe la señal correspondiente. Una cuenta vinculada puede cotizar sin clave. La clave se transmite en el cuerpo POST de cotización y pedido y se conserva en memoria mientras se usa la identidad. Cambiar de código o sesión, quitar el cupón o completar el pedido la descarta. Queda fuera del borrador persistente, de los parámetros de URL, del pedido y de las comunicaciones. El servidor revalida identidad, asignación, vigencias y límites en la transacción.

La asignación automática se mantiene ligada al pago y la entrega. `VOLVER5` se comprueba como configuración sintética de segunda compra con 500 puntos básicos y límite por cliente. El flujo normal reserva al crear un pedido pendiente, consume al confirmar pago y libera una sola vez cuando se cancela un impagado. Una cancelación después del pago conserva el consumo. Las pruebas ejercitan concurrencia, rollback y reintento.

## Salidas e historial

Confirmación, historial del cliente, detalle administrativo y correo usan el snapshot del pedido. Los lectores de pedidos antiguos recurren al importe y código históricos. La notificación de alta al propietario incluye el descuento confirmado por el servidor, sin datos de asignación. No se identificó un generador independiente de recibos en los flujos locales inspeccionados; el resumen persistido del correo ya incluye el desglose.

## Transición y F02

Desde F01.4, PRIMER10 solo tiene lectura histórica y nunca se admite en un pedido nuevo, incluso con el motor general desactivado. Las reservas existentes se pueden confirmar o liberar. Se conservan los descuentos, la auditoría histórica y el soporte de F02/F02.1. Véase [activación y rollback](MIXSABOR_COUPON_PRODUCTION_ACTIVATION.md).

F02 puede identificar el descuento por `orderId` y leer estado, snapshot e identificador de asignación. La readquisición deberá revalidar cupo, autorización y disponibilidad del pedido dentro de la misma transacción, sin recalcular el importe contratado ni activar automáticamente una asignación revocada. Esta fase no implementa readquisición.

## Validación

Pruebas acotadas con MongoDB local desechable y datos sintéticos. Se verifican el dry-run y staging, cotización frente a manipulación, claves privadas, deduplicación, adopción del borrador, pago, entrega, cancelación, historial y comportamiento con los flags.

Pasaron 95 pruebas relacionadas y el recorrido adicional en Chrome a 1360 y 390 px. En escritorio se verificó un cupón fijo, el cambio de cantidad y quitar y volver a aplicar. En móvil se verificó un cupón privado, la clave en memoria y la confirmación del importe persistido. Ambos recorridos llegaron a pedido pendiente en la API local. El build pasó con la advertencia preexistente de presupuesto CSS de administración de productos.


## Rectificación F01.4 · Capacidad efectiva

`GET /api/coupons/capabilities` responde sin caché con `engineEnabled` (valor efectivo de `COUPON_ENGINE_ENABLED`) y `acceptsNew` (motor habilitado y `COUPON_ACCEPT_NEW` permitido). Carrito y checkout consultan este estado al entrar y al volver al foco. La administración obtiene los mismos valores de su resumen sin caché. Los avisos distinguen motor apagado y admisión pausada, y desaparecen cuando ambos valores son verdaderos. La API sigue verificando condiciones y admisión al cotizar y crear el pedido.

El backend local de desarrollo en el puerto 3001 comunicó `engineEnabled: false`, `acceptsNew: false`. Ninguno de los dos flags estaba definido en el archivo local `Backend/.env`. Esto no identifica los valores de producción. En el MongoDB desechable se verificaron los tres estados efectivos y se cotizó un cupón privado asignado desde una ficha, tanto en carrito como en checkout.


## Canje con un solo código

El cliente introduce solo el código. Los cupones asignados requieren iniciar sesión en la cuenta destinataria. Las asignaciones antiguas sin vínculo admiten una cuenta del mismo correo que ya existía al asignarlas. Administración puede vincular el registro manual antiguo desde la ficha si el cliente se registró después. La clave personal anterior dejó de utilizarse y no se comparte.
