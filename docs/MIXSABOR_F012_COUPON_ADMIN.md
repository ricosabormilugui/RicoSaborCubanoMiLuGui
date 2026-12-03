# MIXSABOR · F01.2 · Administración de cupones

## Panel

La ruta privada `/admin/cupones` usa el guard de administración y carga Angular bajo demanda. La navegación de administración enlaza con la nueva sección. La página toma de MiTiendaPerso el formulario compacto, la lista con estado y el control de activación. MIXSABOR añade importe fijo, filtros paginados, restricciones de catálogo, confirmaciones e historial por pedido.

El editor agrupa vigencia, límites y catálogo en secciones desplegables. Reutiliza `AdminProductService`, `ProductCategoryService`, los botones del tema y `ConfirmDialogService`. Los importes en euros y porcentajes se convierten a céntimos y puntos básicos antes de enviar el contrato F01.1. Las fechas se muestran en la zona del navegador y se envían como instantes ISO UTC. El backend sigue validando condiciones, códigos y permisos.

## API y utilización

- `GET /api/admin/coupons` conserva la paginación por cursor y admite `search`, `status`, `type` y `validity`.
- `POST /api/admin/coupons`, `PUT /api/admin/coupons/:code` y `DELETE /api/admin/coupons/:code` conservan creación, sustitución y archivado lógico. La activación cambia el estado de la definición.
- `GET /api/admin/coupons/summary` devuelve cupones habilitados dentro de su vigencia, reservas, consumos y descuentos confirmados del motor general. Los descuentos se suman desde los snapshots consumidos. Los registros legacy pendientes de reconciliar quedan fuera de esas cifras.
- `GET /api/admin/coupons/:code/redemptions?after=ID` devuelve el agregado del cupón y hasta 30 registros por identificador de pedido. Cada redención muestra su estado actual, la fecha del registro o de la última transición cuando existe, la base elegible y el descuento original. El modelo F01.1 guarda el estado actual de cada redención. La respuesta excluye los aliases de identidad.

## PRIMER10 y dependencias de F01.3

PRIMER10 permanece en su flujo actual. La pantalla indica cuándo falta la reconciliación y, si ya existe en el catálogo, permite consultar su historial sin editar ni archivar mientras el motor esté desactivado. El backend reitera ambas restricciones y rechaza el alta duplicada. No se reinician usos ni reservas.

F01.3 debe integrar la cotización en carrito y checkout y verificar el recorrido de compra completo. La activación exige la reconciliación y preparación de colecciones e índices especificadas en F01.1. Para las pruebas de esta fase se utilizó exclusivamente MongoDB local desechable y datos sintéticos. La colección vacía de Atlas y la conexión de producción permanecieron intactas.

## Validación

- Pruebas específicas con MongoDB local para permisos, creación, duplicados, edición, activación, archivado, filtros, restricciones de catálogo, snapshots, paginación y bloqueo de PRIMER10.
- `npm run build` y `git diff --check`. El build muestra la advertencia de presupuesto del CSS existente de administración de productos.
- Prueba en Chrome con la aplicación compilada y API local a 1360 × 900 y 390 × 844. Verificó navegación desde el panel, carga, error y reintento, resultados vacíos, validación, selección de producto, alta e historial. Se revisó el tema claro en escritorio y el oscuro en móvil, sin desbordamiento horizontal.
