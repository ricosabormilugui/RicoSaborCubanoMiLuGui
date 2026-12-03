# MIXSABOR — F03 · Relleno extra de tartas

## Configuración

En **Administración → Productos → Personalización**, activa **Ofrecer relleno extra** y elige qué rellenos del producto pueden ofrecerse como extra. Introduce un importe único o uno por cada tamaño. El precio se guarda en céntimos y admite 0 €. La modalidad por tamaño exige selección de tamaño única y un precio para cada tamaño configurado. Una tarta antigua queda deshabilitada hasta que se guarde la configuración.

## Modelo y API

- `product.customizationOptions.extraFilling` contiene `fillingIds` y uno de `priceCents` o `pricesBySize`. El editor conserva los identificadores de las opciones existentes y usa las mismas listas de rellenos y tamaños.
- `POST /api/admin/products` y `PUT /api/admin/products/:id` validan el conjunto de opciones y precios. El catálogo devuelve la configuración en el contrato de producto existente.
- La ficha deriva un grupo opcional de selección única, `extraFilling`. Se puede elegir el mismo relleno que el principal o uno distinto. Si el precio depende del tamaño, la opción aparece al elegir un tamaño y mantiene el relleno elegido al cambiar a otro tamaño compatible.
- El grupo forma parte de la identidad de la línea y de la huella idempotente. El carrito conserva el precio mostrado hasta que el cliente acepta el nuevo importe. Si se retira una opción, puede quitar el extra o editar la tarta. Checkout bloquea el envío mientras haya cambios por aceptar.
- `POST /api/orders` vuelve a resolver producto y opciones en el catálogo, calcula en céntimos y devuelve `409 EXTRA_FILLING_PRICE_CHANGED` o `409 EXTRA_FILLING_UNAVAILABLE` si la selección o el importe deben revisarse. El suplemento aumenta el subtotal de la línea y su base elegible de cupones según las reglas existentes. Envío, fiscalidad, stock y antelación siguen usando sus reglas vigentes.

## Historial, comunicaciones y recuperación

El pedido guarda selección principal y adicional, suplemento por unidad, suplemento total, cantidad y precio final dentro de sus líneas canónicas. Confirmación, historial, administración, cocina, correos y notificaciones usan lo contratado. El correo de confirmación reutiliza el desglose del pedido que sirve de comprobante. Se mantiene la lectura de pedidos antiguos cuando falta el grupo.

F02 recupera las líneas guardadas, incluso si se retiró la configuración de catálogo. La prueba regulariza un pedido entregado y compara las líneas completas, el importe, la fecha y el cupón con los del pedido original.

## Validación y reversión

- Integración de cupones, recuperación y plantillas de correo contra MongoDB desechable en loopback. El caso F03 verifica réplica y base efectivas, edición válida e inválida, suplemento único y por tamaño, precios falsos y desactualizados, cupón fijo y porcentual, separación de líneas, repetición idempotente y conservación histórica.
- Pruebas existentes del configurador, carrito, checkout, precios y preparación. Build Angular y `git diff --check`.
- Chrome a 1360 y 390 px con datos sintéticos. Se verificaron editor, selección y cambio de tamaño, carrito y aceptación de un cambio de precio en un carrito guardado.
- Para dejar de ofrecer el extra, desactívalo en el producto. Conserva el soporte de lectura de pedidos históricos y permite que los carritos guardados retiren la opción al revisarse. La fase no requiere migraciones ni cambios de variables de entorno.
