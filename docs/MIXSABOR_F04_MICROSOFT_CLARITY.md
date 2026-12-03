# MIXSABOR — F04 · Microsoft Clarity

## Integración y privacidad

`ClarityService` espera una decisión explícita de la versión 2 y la navegación final de Angular antes de intentar cargar asíncronamente un único script por documento. Una configuración deshabilitada o inválida deja la integración inactiva. Un bloqueo o error de carga no interfiere con la navegación. La analítica se consulta en el panel externo de Microsoft. Los eventos comerciales del buscador prescinden de identificadores de usuarios.

La allowlist admite `/`, `/productos`, `/categoria/:category` y `/producto/:slug` con segmentos públicos, sin parámetros de consulta, parámetros de segmento ni fragmentos. Quedan fuera carrito, checkout, administración, contacto, acceso, registro, restablecimiento, cuenta, pedidos, notificaciones, páginas legales y el resto de rutas. Los enlaces históricos con texto en URL quedan fuera. El buscador actual conserva el término solo en el navegador, mediante estado local de navegación y un traspaso de un solo uso en la pestaña cuando cambia de documento. Cuando Clarity está configurado, la frontera entre rutas elegibles y excluidas usa un nuevo documento antes de que Angular active el destino. Dentro de cada política se mantiene la navegación SPA ordinaria. La transición de documento suprime el referrer del origen y el script se solicita sin referrer. Los datos comerciales se conservan en su almacenamiento habitual.

F04.1 adopta el modo **Equilibrado**, ya elegido para MixSabor, para que el catálogo comercial público sea visible. El marcado `data-clarity-mask="True"` protege además menú y cuenta, búsqueda, formulario de newsletter, notificaciones y diálogos globales. La ficha admite actualmente selección de opciones de catálogo. Los campos personales, dedicatorias o imágenes aportadas por usuarios que se incorporen en el futuro deberán quedar excluidos o enmascarados explícitamente antes de habilitarlos en páginas elegibles. La validación del SDK real debe comprobar el contenido capturado y los destinos de red, incluidos metadatos, atributos, URLs y referencias. [Enmascarado de Microsoft](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-masking)

## Preferencias y retirada

Se conserva la clave de almacenamiento `ricosabor-cookie-consent-v1` y se cambia la versión del contenido a `2`. Una decisión v1 no contemplaba Clarity y se vuelve a solicitar con las opciones inicialmente desmarcadas. Marketing es independiente de analítica y el consentimiento específico de newsletter sigue su propio flujo. «Configurar cookies» abre la decisión guardada para consultarla o editarla. Aceptar todas y rechazar todas tienen la misma presentación.

La API Consent V2 recibe `analytics_Storage: 'granted'` solo con consentimiento analítico y `ad_Storage: 'denied'` en todos los casos. Al retirar permiso se guarda la decisión primero, se envía la denegación si se inició el script, se expiran `_clck` y `_clsk` y se recarga el documento instrumentado. Las otras pestañas reciben el evento de almacenamiento. Un documento instrumentado conservado en la caché de navegación se detiene al quedar suspendido y se recarga al restaurarse. Desde la aplicación solo se pueden eliminar cookies de su propio dominio. Microsoft documenta por separado sus cookies y los casos de terceros. [Consent V2](https://learn.microsoft.com/en-gb/clarity/setup-and-installation/clarity-consent-api-v2) · [Cookies](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-cookies) · [Guía AEPD](https://www.aepd.es/guias/guia-cookies.pdf)

## Eventos comerciales del buscador

El buscador global informa al confirmar o elegir un resultado. El campo del catálogo informa al pulsar Intro, salir del campo o abrir un resultado, sin emitir en cada pulsación. Si una búsqueda ya se confirmó desde el buscador global, abrir el catálogo no repite ese evento.

| Evento | Etiquetas asociadas |
|---|---|
| `mixsabor_search` | `mixsabor_search_results` contiene el recuento. `mixsabor_search_product` y `mixsabor_search_category` llevan slugs públicos si el término coincide con el nombre o slug del catálogo. |
| `mixsabor_search_no_results` | El recuento es cero. Las búsquedas sin coincidencia comercial carecen de etiquetas con el término. |
| `mixsabor_search_select` | `mixsabor_search_selection` contiene el slug público del producto seleccionado, cuando existe. |

Solo se envían desde rutas permitidas y con analítica aceptada. El término libre queda fuera de las llamadas al SDK y de las nuevas URLs. El input local y el buscador global tienen máscara explícita. Los campos personales, las fotos privadas y los textos de pedidos siguen fuera de la captura.

En el proyecto **MixSabor**, abre **Recordings → Filters → User actions → Smart events** y elige `mixsabor_search`, `mixsabor_search_no_results` o `mixsabor_search_select`. Usa **Custom filters → Custom tags** para filtrar por los slugs y el recuento. Las etiquetas filtran sesiones y pueden agrupar varios valores si la misma sesión hizo varias búsquedas. En la grabación sintética comprueba que el contenido público se vea, que el valor del buscador y otros datos personales estén enmascarados y que las páginas sensibles queden fuera. [API de Clarity](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-api) · [Filtros](https://learn.microsoft.com/en-us/clarity/filters/clarity-filters)

## Configuración y activación

| Variable | Local autorizado (`.env` raíz) | Netlify producción | Netlify previews y staging |
|---|---|---|---|
| `CLARITY_ENABLED` | `true` | `false` | `false` |
| `CLARITY_PROJECT_ID` | `znbsixx6o1` | Opcional mientras esté desactivado | Vacío |

`.env.example` propone `CLARITY_ENABLED=false` e ID vacío. `.env` y los JSON generados están ignorados por Git. En local, `npm start` y `npm run watch` procesan el `.env` ubicado junto a `package.json`; una variable del proceso prevalece sobre el archivo. Detén y reinicia el comando al cambiar la configuración. Para desactivar temporalmente basta lanzar el comando con `CLARITY_ENABLED=false` en su entorno. Angular consume JSON generado y solo los dos valores públicos llegan al bundle.

En Netlify, abre **Project configuration → Environment variables** y configura ambas variables con alcance **Builds**. Mantén separadas las configuraciones de **Production**, **Deploy Previews** y **Branch deploys** (incluido `staging`). Deja todos desactivados durante F04.1. `npm run build` y `npm run build:staging` ejecutan el generador con las variables del proceso de compilación e ignoran el `.env` local. El flujo existente de Netlify usa esos scripts. Ante un cambio de variables hay que volver a compilar el frontend. Render y `Backend/.env` quedan fuera de esta configuración.

1. Acceder al proyecto MixSabor existente en [Microsoft Clarity](https://clarity.microsoft.com/), asociado a `https://mixsabor.milugui.com/`. Según la configuración facilitada, tiene detección de bots activa, cookies por defecto desactivadas e integraciones publicitarias desconectadas.
2. En **Settings → Masking**, confirmar **Balanced** y revisar que las superficies sensibles no tengan excepciones.
3. En pruebas autorizadas, revisar el panel y DevTools antes de consentir, tras conceder y al retirar. Confirmar grabaciones, mapas de calor, exclusiones, enmascarado y ausencia de publicidad. Revisar la política y los términos aplicables, incluido el tratamiento y las transferencias, antes de producción.
4. Si se autoriza producción, establecer el ID de MixSabor y el flag en el contexto **Production** y generar un build aprobado. Para revertir, poner el flag en `false` y publicar un build aprobado.

## Políticas y CSP

Se actualizaron las páginas de cookies y privacidad con la finalidad, categorías de datos, opción de rechazo y retirada, derechos y plazos de cookies propias y retención de datos. Se mantuvieron identidad legal y contacto. Las duraciones de las cookies propias proceden de las constantes del SDK y deben contrastarse con el SDK realmente servido antes de publicar la política asociada a la activación. [SDK oficial](https://github.com/microsoft/clarity/blob/master/packages/clarity-js/types/data.d.ts) · [Retención](https://learn.microsoft.com/en-gb/clarity/data-retention) · [Preguntas frecuentes y transferencias](https://learn.microsoft.com/en-us/clarity/faq)

El repositorio no declara CSP para el frontend en `netlify.toml`, `index.html` ni la configuración estática inspeccionada. No se pudieron verificar las cabeceras efectivas del sitio público desde este entorno. Antes de activar, revisar también posibles cabeceras del alojamiento o proxy. Si existe una CSP, partir de la lista oficial de orígenes, observar los recursos solicitados en pruebas con publicidad denegada y añadir solo los hosts requeridos por directiva. No se cambió la configuración del alojamiento. [CSP de Clarity](https://learn.microsoft.com/en-gb/clarity/setup-and-installation/clarity-csp)

## Validación

Pasaron 46 pruebas de preferencias, rutas, configurador, checkout, temas y cupones, incluida la integración con una réplica desechable de MongoDB local. En Chrome, mediante DevTools con un proveedor simulado, se comprobaron las dos resoluciones (1360 y 390 px) y los temas claro y oscuro. Se observaron cinco intentos de red interceptados, todos al endpoint del script sin referrer. Se verificaron rechazo, marketing sin analítica, renovación de v1, carga única, cookies simuladas, retirada local y entre pestañas, rutas excluidas, bloqueo del proveedor y salto de ruta durante la carga. El carrito, el relleno extra, la sesión autenticada y el cupón persistieron al entrar en checkout. El ID simulado solo se inyectó en la respuesta HTTP del servidor de pruebas. Esa primera fase dejó la configuración real pendiente.

### F04.1 con el proveedor real

Pasaron 49 pruebas acotadas. Se verificó el arranque HTTP de Angular con el flag local activo e inactivo y el fallo cerrado ante una variable ausente o inválida. El build equivalente a Netlify conservó el ID configurado con el flag desactivado. Un valor ajeno de prueba no apareció en el bundle. `git diff --check` pasó.

En Chrome y un servidor local con catálogo, cookies y rutas sintéticos, DevTools observó cero solicitudes a Clarity antes de consentir y después de rechazar. Al aceptar analítica, el tag del proyecto y el SDK real respondieron HTTP 200 y `/collect` respondió 204. El tag se agregó una vez por documento y recibió al iniciar Consent V2 con analítica concedida y publicidad denegada. Se observaron `_clck` y `_clsk` después de aceptar, y ambas desaparecieron al retirar el consentimiento y recargar. Carrito, checkout y administración quedaron fuera de la carga. La navegación a carrito salió del documento instrumentado.

Se verificaron llamadas al SDK real para coincidencia de producto, búsqueda sin resultados y selección. El texto sintético de prueba no se incluyó en las llamadas comerciales ni en las URLs. Las respuestas HTTP del colector no acreditan por sí solas que las grabaciones o los eventos se muestren correctamente en el dashboard, ni permiten concluir qué aparece en la reconstrucción visual. La revisión de grabaciones, mapas de calor y eventos de la sesión sintética requiere acceso al proyecto. También siguen pendientes las cabeceras efectivas y la revisión legal y operativa antes de activar producción.
