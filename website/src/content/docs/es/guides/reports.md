---
title: Reportes
description: Cómo guardar una ejecución en un directorio, qué contiene, cómo subirla al servicio de reportes y cómo consultarla.
---

Cuando un test falla en tu máquina, la terminal alcanza. Cuando falla en CI a las tres de la mañana, alguien tiene que poder ver qué pasó sin repetir la ejecución. Para eso sirve un reporte: la ejecución completa, paso por paso, con sus capturas de pantalla y el motivo de cada fallo.

Lynkeus separa dos cosas. El **directorio de la ejecución** es un conjunto de archivos que escribe la CLI, gratis y en tu máquina. El **reporte alojado** es una página en [lynkeus.io](https://lynkeus.io) que tu equipo abre con un enlace; es un servicio aparte (los planes están en [lynkeus.io/pricing](https://lynkeus.io/pricing)). Esta guía cubre ambos.

## Antes de empezar

- Tienes casos que corren ([guía](/es/guides/writing-cases/)).
- Para la segunda mitad, una cuenta en lynkeus.io.

## 1. Guarda la ejecución en un directorio

```bash
npx lynkeus case run --out run --screenshots
```

`--out <dir>` escribe la ejecución como un directorio. `--screenshots` agrega una captura de pantalla después de cada paso de la app. Al terminar, deberías tener:

```text
run/
  run.json                   cuándo empezó y terminó, en qué corrió, los totales
  cases.jsonl                una línea por intento de cada caso, en orden
  settings-dark-mode/        la evidencia del primer intento de ese caso
    01-app-press-settings-button.png
    01-app-press-settings-button.json
    …
```

Aun sin `--screenshots`, una ejecución con `--out` guarda una imagen de la pantalla en cada paso que falla, tomada antes de que el teardown la cambie. El host sin pantalla no dibuja nada: ahí el paso dice por qué no hay imagen (`noShot`).

Hay tres opciones de evidencia, y las tres necesitan `--out`:

| Opción | Qué guarda |
|---|---|
| `--screenshots` | Una imagen de la pantalla después de cada paso de la app, y a su lado un `.json` con lo que la pantalla contenía. |
| `--video` | Una película de cada caso: del simulador, del emulador o teléfono Android (3 minutos como máximo) o de Lynkeus FastSim. Cada paso anota en qué segundo empezó. |
| `--video-fps <n>` | Los cuadros por segundo de la película. Por defecto, 30. |
| `--video-scale <n>` | Los píxeles por punto de la película, donde el host lo permite (fastsim: de 1 a 3, y 2 si no lo indicas). |
| `--video-touches` | Con `--video`: el punto donde cada paso tocó o deslizó. El reporte en la web lo marca sobre la película al reproducirla; el archivo de video queda sin marcas. |

La película de cada caso queda como `video.mp4` en la carpeta del caso. Cada tipo de evidencia se toma solo donde el host puede. El host sin pantalla que incluye Lynkeus no dibuja nada que capturar, así que ahí no habrá imágenes; en un simulador o un emulador sí.

La película se hace donde se pueda. Un host que filma por su cuenta lo dice al presentarse con un comando llamado `record` (lo lista `lynkeus hello`); Lynkeus FastSim es uno. En un simulador de iOS filma el sistema, con `xcrun simctl io recordVideo`. En un emulador o un teléfono Android filma `adb shell screenrecord`, en tramos de hasta 3 minutos (su límite) que se unen con `ffmpeg` si está instalado, y el CLI se trae el archivo al terminar el caso. Cada paso anota en qué segundo de la película empezó. El host sin pantalla que incluye Lynkeus no dibuja nada: ahí una ejecución con `--video` no tiene película, y al terminar lo avisa con `⚠ --video kept no film: …`.

En FastSim, una película puede durar menos que su caso. FastSim filma con el reloj de la app, que se adelanta mientras ella espera, y por eso quedaban tramos largos sin movimiento. Si `ffmpeg` está instalado, Lynkeus los recorta. La duración de cada paso sigue siendo la real.

Antes de guardar una película, Lynkeus revisa que se pueda reproducir: el archivo tiene que tener su índice y una duración. Si un grabador corrió pero dejó un archivo vacío o sin índice, Lynkeus lo borra junto con lo que el grabador dejó al lado (`video.mp4.sb-…`). Las advertencias del caso dicen por qué (`no film: the file is empty: the recorder never finished it`), la ejecución termina con `⚠ --video: N of M case(s) have no film that plays`, y `evidence` responde `⚠ film missing for …` y falla. Cuando un `app.relaunch` vuelve a arrancar un host de FastSim, primero se cierra la película que venía grabando y el host nuevo empieza otra. Si eso pasa después del primer paso, lo filmado antes queda en `video.1.mp4`, y el caso avisa en qué paso empieza `video.mp4`.

Si el host que filma está en otra máquina, la película se hace allá, en una ruta que no existe en la tuya. Al terminar el caso, el CLI le pide al host cuánto pesa la película y se la trae en trozos al directorio de la ejecución, de modo que el reporte la tiene. Si la película no llega, el caso no falla: simplemente queda fuera del reporte.

Si una ejecución con `--screenshots` guarda capturas pero le falta la de algún paso, no lo deja pasar en silencio: el caso avisa `no frame at step(s) …`, cada uno de esos pasos lleva `noShot` y `evidence` lo lista.

Si un caso falla y se reintenta, el segundo intento deja su evidencia en una carpeta aparte con el sufijo `.2`.

## 2. Lee lo que quedó

`run.json` describe la ejecución entera:

| Campo | Contenido |
|---|---|
| `schema` | La versión del formato. |
| `startedAt`, `finishedAt` | Cuándo empezó y terminó. |
| `git` | El commit y la rama desde los que se ejecutó. |
| `target` | Dónde corrió la app: `ios` (un Simulator), `android` (un emulador o un teléfono), `fastsim-ios`, `fastsim-android` o `headless`. El servicio compara ejecuciones, ordena los intermitentes y lista la historia de un caso por destino, así que un caso que falla en FastSim y pasa en el Simulator no se toma por una regresión ni por un intermitente. |
| `platform`, `native` | La plataforma de la app y si corrió en un dispositivo o simulador. |
| `launch` | La `seed`, el idioma, la zona horaria y el `epoch` que la ejecución pidió al arrancar (ver [Datos de arranque](/es/reference/cli/#datos-de-arranque)); `launch.unsupported` nombra los que el host no pudo aplicar. Falta si no pidió ninguno. |
| `totals` | Cuántos casos hubo y cuántos pasaron, fallaron, no pudieron correr en este host o necesitaron reintento. |

El archivo se escribe al empezar y otra vez al terminar. Una ejecución interrumpida se reconoce porque no tiene `finishedAt` ni `totals`.

Cada línea de `cases.jsonl` es un intento de un caso: su `id`, título, descripción y archivo, el número de intento (1, o 2 para la segunda oportunidad), el resultado, cuándo empezó, cuánto duró y sus pasos. Cada paso dice a qué parte pertenece (`setup` o `steps`), si pasó, falló, se omitió o no se pudo hacer en este host, cuánto tardó, su error, y los eventos que la app envió a su analítica mientras corría. `phases` reparte ese tiempo, en milisegundos, entre lo que el paso esperó: `marks` (anotar dónde estaban la traza y las peticiones antes de actuar), `target` (esperar a que su objetivo esté en la lista, libre y habilitado, incluido desplazarse hasta él), `action` (el comando en sí, con la espera del agente a que el objetivo se quede quieto), `settle` (que la app se calme después), `wait` (un `app.wait`, o la ruta a la que lleva un `app.nav`), `look` (un `app.see`), `events` (leer la analítica de la app) y `relaunch` (un `app.relaunch`, hasta que la app vuelve). Los pasos de una macro suman en el paso que la usa. `other` es el resto, el trabajo del propio runner entre una fase y otra (leer la pantalla, la traza, tomar un cuadro), así que las fases suman exactamente `ms`. Con eso se explica un paso de más de 500 ms: la consola lo detalla al lado de cada paso así de lento, y el reporte lo muestra al pasar el cursor sobre la duración. Si el caso numera sus pasos (`# 3 Un PIN equivocado`), un paso de `steps` lleva además `heading` con esa sección (`3 Un PIN equivocado`); uno anterior al primer comentario numerado, y todos los de `setup`, no lo tienen. Un intento fallido conserva su evidencia: la pantalla, las peticiones y el diagnóstico. El paso que falló en un `app.see` o un `app.wait` sobre un elemento guarda además `looked`: `listing`, la lista completa de elementos de la pantalla al fallar, como la da `lynkeus screen --all` (fuera de la ventana, ocultos con su motivo, tapados; los primeros 150); `scrolls`, los primeros 20 desplazamientos que hizo el paso (`direction`, `atMs` desde que empezó el paso, si el contenido se movió en `moved`, y el primer y el último elemento de la lista `before` y `after`) con `scrollsTotal`; y `target`, si el elemento llegó a estar en el árbol (`found`), su último estado (`last`) y cómo cambió (`seen`: `not in the tree`, `on screen`, `below the window`, `covered`, `inert`, `hidden (<motivo>)`). El error del `see` también dice si el elemento existía, por ejemplo `(found, below the window, after 2 scrolls)` o `(never in the tree, after 2 scrolls)`.

Junto a `run.json` y `cases.jsonl`, el directorio guarda `progress.ndjson`: un evento por línea con el avance de la ejecución (cada caso al empezar y al terminar, y cada paso con su sección). `lynkeus case status run` lo lee durante la ejecución y después. No es parte del formato de la ejecución que lee el servicio.

Ese formato es un contrato. Los tipos (`RunManifest`, `RunCase`, `RunStep`, `RunEvent`) y la constante `RUN_SCHEMA` están en el paquete `lynkeus-protocol`. A un campo solo se le agregan cosas; si cambia el significado de uno existente, sube el `schema`. Un programa que lee estos archivos debe rechazar un `schema` que no conoce.

:::tip
Si solo necesitas un resumen para otra herramienta, `--report <archivo>` agrega una línea JSON por caso a un archivo, sin crear el directorio.
:::

## Mírala como página, sin conexión

Cada ejecución guardada con `--out` deja al terminar una página en el mismo directorio, `report.html`, y la salida dice dónde quedó:

```text
report: /ruta/a/la/app/run/report.html (open it in a browser, offline)
```

La abres en cualquier navegador, sin red ni cuenta. Muestra cada caso con su último intento y dice cómo terminaron los anteriores. Cada paso aparece dentro de su sección, con la captura que se tomó después de él, y cada caso fallido explica por qué falló. Si filmaste con `--video`, un botón en cada paso reproduce la película desde ese punto. También están las peticiones de cada paso, con sus cuerpos, sus eventos, sus logs y lo que hizo el backend. Las capturas y la película son archivos del directorio y la página las enlaza, así que para compartirla compartes el directorio entero: un artifact de CI o un zip.

`lynkeus report html <dir>` vuelve a escribir la página, por ejemplo para una ejecución que hizo una versión anterior. Con `--embed`, las capturas quedan dentro de la página tal como están guardadas (AVIF o PNG, sin recodificar) y la película sigue siendo un archivo junto a ella: manda la carpeta si la quieres. `--embed-film` mete también la película, y la página pesa mucho más. El comando imprime el tamaño y avisa si pasa de 10 MB. Por MCP, la herramienta es `report_html`.

## 3. Configura los reportes y dale una clave a Lynkeus

```bash
npx lynkeus reports setup
```

Escribe el bloque `report` en `lynkeus.config.json`, crea un archivo para la clave, `.lynkeus/reports.env`, vacío y fuera de git, y te dice lo que queda por hacer:

1. Entra a [lynkeus.io](https://lynkeus.io/#keys) con Google o GitHub. Obtienes una organización propia, o te unes a la que te invitó.
2. En **API keys**, crea una clave (lo hace un propietario de la organización). Se muestra una sola vez.
3. Pégala después de `LYNKEUS_REPORTS_KEY=` en `.lynkeus/reports.env` y guarda.

La variable `LYNKEUS_REPORTS_KEY` del entorno gana sobre el archivo: así CI la recibe de sus secretos. La CLI habla con `https://lynkeus.io` salvo que `LYNKEUS_REPORTS_URL` nombre otro servicio.

Después, `npx lynkeus status` dice si la clave funciona, con una sola llamada que lee tu plan, y si no, por qué: falta la clave, el servicio la rechaza o el plan de la organización no admite otro proyecto. Nunca la imprime.

### Qué define `report`

```json title="lynkeus.config.json"
{
  "report": { "project": "tienda", "push": { "caseRun": false, "evidence": true, "ci": true } }
}
```

`project` es el proyecto bajo el que se archivan las ejecuciones (sin él, el nombre de la carpeta de la app). `push` dice qué ejecuciones se suben solas: `case run`, `evidence` y `lynkeus ci`. `reports setup` activa `evidence` y `ci` y deja `case run` apagado, porque al escribir un caso se ejecuta muchas veces y no hace falta guardar cada intento. `--push-on case-run,evidence,ci` (o `none`) elige, y `--project` nombra el proyecto. Para una ejecución suelta, `--push` sube y `--no-push` no.

### Con un agente de IA

Un agente conectado por MCP hace lo mismo con la herramienta `reports`: `setup`, y luego `list`, `history`, `flaky` y `push`. La clave nunca pasa por él: ningún argumento la recibe, nada la imprime y las instrucciones del servidor le piden no abrir el archivo. La pegas tú.

## 4. Sube la ejecución

Lo que cubre `report.push` se sube solo. Para lo demás, agrega `--push`:

```bash
npx lynkeus case run --out run --screenshots --push
```

Un `case run` que se sube solo y no recibió `--out` deja su carpeta en `.lynkeus/runs/push/`.

Con `--push`, el reporte se crea cuando la ejecución empieza y se va llenando caso por caso, así que su dirección funciona desde el primer caso: la CLI la imprime al empezar (`report: https://lynkeus.io/r/… (it fills as the cases run)`) y tu equipo puede abrirla mientras la suite corre. Si algún envío falla a mitad de camino, se reintenta al final. Un servicio de reportes anterior a esto no admite el llenado progresivo: recibe la ejecución entera al terminar, como antes. Al final del resumen verás la dirección y qué cambió respecto de la ejecución anterior:

```text
3/4 passed · report: https://lynkeus.io/r/…
newly failing (1): checkout-gift
fixed since the run before (1): settings-dark-mode
run folder: 48.2 MB on disk · `lynkeus report prune . --older 7d` frees old ones
```

Para contar como arreglado, el caso tiene que haber corrido en esta ejecución y pasado. Si falló en la anterior y esta vez no corrió, porque subiste solo algunos archivos o porque se acabó el presupuesto, aparece en otra línea: `failed the run before, not run in this one (n): …`.

La CLI habla con `https://lynkeus.io` salvo que `LYNKEUS_REPORTS_URL` nombre otro servicio.

Adonde va la subida y qué lee están acotados. La dirección del servicio tiene que ser HTTPS (para un servicio en tu propia máquina vale loopback) y no llevar credenciales, y no se sigue ninguna redirección: tu clave solo viaja a la dirección que pusiste. Un enlace simbólico en la carpeta de la ejecución, o un enlace duro a un archivo de afuera, se rechaza en lugar de enviar lo que apunta.

La subida nunca decide cómo salió la ejecución. Sin una clave utilizable, la CLI lo avisa antes de empezar y ejecuta igual. Falte la clave o falle el envío, los resultados y el código de salida son los de los casos, la línea del conteo termina en `⚠ report not uploaded` y otra dice el motivo y cómo reintentar:

```text
3/4 passed · ⚠ report not uploaded
⚠ the report was not uploaded: creating the run: the service refused the key (revoked or mistyped). The results above stand; retry with `lynkeus report push /ruta/a/run`
```

Un archivo que el servicio no acepta (por su tipo o su tamaño) queda afuera y se nombra; el resto de la ejecución sube igual. Volver a subir una carpeta (después de una subida que se cortó a la mitad, o de una que ya hizo `evidence`) sigue con el mismo reporte en vez de crear otro.

La última línea dice cuánto ocupa la carpeta de la ejecución. Las carpetas se acumulan: `lynkeus report prune <carpeta> --older 7d` borra las que terminaron hace más de lo que le digas (`--dry-run` lista sin borrar), y la clave `report.afterPush: "delete"` de la [configuración](/es/reference/configuration/#reportes-report) borra la carpeta apenas el servicio tiene todos sus archivos. Los reportes ya subidos no se tocan.

Una ejecución que ya tienes guardada se sube después con:

```bash
npx lynkeus report push run --project mi-app
```

`--project` es el proyecto bajo el que se archiva. Si lo omites, vale `report.project` y, si no está, el nombre de la carpeta de la app. Vale igual en `case run --push`.

## Qué muestra el reporte

El reporte presenta cada caso con sus pasos. Junto a ellos corre la película, sincronizada con el paso que se está viendo, o la captura de pantalla de cada paso. Desde 0.5.0, un host que puede (Lynkeus FastSim) guarda las capturas en AVIF, cerca de un quinto de lo que pesa un PNG. Las de un simulador o un emulador llegan como PNG y la CLI las vuelve a codificar en AVIF, con lo que quedan en un 4 % de su peso; `--frames png` las deja en PNG, para comparar píxel por píxel. Arriba de los pasos va de qué se trata el caso: `description`, `why`, `given`, `ticket` y `expected`. Los pasos de un caso largo se agrupan por las secciones numeradas del caso (`# 3 Un PIN equivocado`), como están escritos en él. Una petición que contestó un mock del caso lleva la marca `mocked`, y los motivos de un fallo no culpan al backend por esa respuesta. Cada paso lista los eventos de analítica que envió, con el servicio al que fueron (más de 40 servicios: Mixpanel, Amplitude, Segment, PostHog, RudderStack, Firebase y Google Analytics, Meta, TikTok, AppsFlyer, Adjust, Branch, Braze, Iterable, Customer.io, MoEngage, OneSignal, Intercom, Sentry, Datadog, New Relic, Bugsnag, Embrace, Instabug, FullStory, LogRocket, Smartlook, Hotjar, Heap, Pendo, mParticle, Statsig, LaunchDarkly y otros), y las peticiones que mandó la app, con encabezados y cuerpos de ida y de vuelta. Los secretos (contraseñas, códigos, tokens, números de tarjeta, `Authorization` y cookies) se reemplazan por `…` y un cuerpo se corta a los 16 000 caracteres; desde 0.5.0, en toda ejecución con `--out`. Un caso fallido muestra por qué falló. La ejecución aparece en **Runs** con su rama y su commit.

Si ejecutaste con `--traces`, cada paso muestra además las peticiones que envió la app, con lo que mandó y lo que recibió, y los jobs y llamadas que el backend disparó por cada una. Las consultas a la base nunca se guardan ni se muestran, porque nombran tus tablas. Está en [trazas del backend](/es/guides/backend-traces/). Si `cases.serverEvents` nombra un fixture que los lee, también aparecen los eventos que tu backend mandó a su analítica, marcados BACKEND.

Arriba, el reporte enlaza el commit al repositorio, dice en qué commit estaba la ejecución anterior del proyecto (con un enlace para compararlos) y avisa si la ejecución tenía archivos con cambios sin commitear.

### Qué cambió en un caso

La pestaña **Avisos** responde si hay algo que mirar. Para eso el reporte toma las últimas diez pasadas del caso, en el mismo proyecto y destino, y muestra solo las novedades:

- un fallo en un caso que antes pasaba;
- un evento de analítica que dejó de salir, o uno que antes no estaba;
- un error que no aparecía;
- más del doble del tiempo habitual. Si toda la ejecución fue lenta, la culpa es de la máquina y no se avisa; para distinguirlo hacen falta tres casos en la ejecución y tres pasadas anteriores;
- una pantalla distinta: falta un botón, un texto fijo dice otra cosa, un control cambió de tamaño o de lugar. Ves las dos pantallas, con el cambio recuadrado.

No todas las ejecuciones sirven para comparar. Cuentan las de tu misma rama y las de código que la tuya ya incluye, es decir, la rama principal y los pull requests mergeados. Si otra persona prueba un cambio en un pull request abierto, no aparece como novedad en el tuyo. Tampoco aparece lo que ya había cambiado en la rama principal. Las ejecuciones con cambios sin commitear quedan afuera, salvo que la tuya también los tenga y sea de la misma rama.

Para saberlo, cada ejecución envía los hashes de sus últimos 300 commits y los números de los pull requests que mergearon, nunca sus mensajes. En CI hace falta bajar el historial (`fetch-depth: 0`). Si la CLI es anterior a este cambio, se compara con la misma rama y con `main` o `master`.

La primera vez que algo cambia queda en **Sin confirmar**. Si la ejecución siguiente lo repite, pasa a ser un aviso. Lo que a veces está y a veces no, no cuenta como novedad, y tampoco lo que la pantalla cambia sola, como un carrusel o banners que se alternan. Si falta algo en una pantalla que la ejecución vio una sola vez, quizá todavía estaba cargando: el reporte espera a la ejecución siguiente para decirlo. Cada aviso se puede contestar: **Es lo esperado** lo toma como la nueva referencia y **Ya lo sabemos** pide un motivo o un ticket. La respuesta vale para todo el equipo, solo para esa cosa en ese caso, y deja de valer si vuelve a cambiar. Los cambios de pantalla son la excepción: aunque veinte casos pasen por la misma pantalla, el aviso es uno solo y se contesta una vez para todos.

Las pantallas se comparan por sus elementos y no por sus píxeles: que cambie un saldo, un nombre o una fecha no es un cambio de pantalla. A cambio, no se detecta un color, un ícono ni una sombra distintos. Hacen falta tres ejecuciones con `--screenshots` (`evidence` ya las hace así), porque dos pasadas tienen que coincidir antes de que una tercera pueda diferir. En ellas la CLI sube también `screens.json`, con los textos a la vista, los `testID` y las posiciones de cada caso que pasó. No incluye lo escrito en los campos ni lo que se estaba moviendo.

### Cómo moverte en un reporte

- La lista de casos empieza por los que fallaron y sigue con los que pasaron pero traen algo nuevo. Se pliega a una columna de íconos con su botón o con `[`.
- A la izquierda está la recorrida del caso, pantalla por pantalla, y pestañas con sus eventos, sus avisos y lo que el caso dice de sí mismo. A la derecha, el detalle del paso elegido: red, eventos y logs.
- La búsqueda filtra pasos, eventos, propiedades y servicios mientras escribes; `/` la enfoca. Los eventos del paso tienen su propio buscador.
- Los eventos de un paso van en el orden en que salieron. Una pastilla por servicio los muestra u oculta, y las llamadas de SDK (`setAttribute`, `identify`, `updateUser`…) quedan plegadas en el lugar donde ocurrieron.
- El mapa de eventos muestra qué servicio recibió qué en cada paso, una fila por paso y una columna por servicio: un paso que tendría que haberle avisado algo a un servicio y no lo hizo queda como un hueco.
- **Copiar para mi agente** deja en el portapapeles qué pasó en el caso, qué hay de nuevo y cómo leer el resto por el servidor MCP del servicio, para pegarlo en el agente de IA que uses. Por ese servidor el agente recibe los mismos avisos, y si un fallo ya es conocido.

## Planes y retención

Cuánto tiempo se conservan las ejecuciones, cuántos proyectos admite la organización y si se guardan las películas depende del plan: los detalles están en [lynkeus.io/pricing](https://lynkeus.io/pricing). Las ejecuciones más antiguas de lo que conserva el plan se borran solas, junto con sus archivos.

Si el plan de tu organización no conserva algo que subes, como una película, la CLI lo omite y lo dice junto a la dirección del reporte: `(not kept on this plan: checkout-gift/video.mp4)`. El resto del reporte sube normalmente.

`npx lynkeus report plan` muestra el plan de la organización; con `--upgrade` imprime la dirección donde se cambia, y con `--manage` la de la suscripción y la facturación.

## Consultar los reportes desde la terminal

```bash
npx lynkeus report list --limit 10
```

Cada línea es una ejecución (y debajo, los casos que pasaron pero [dejaron de enviar eventos](/es/guides/analytics-events/#cuando-un-evento-deja-de-enviarse) o encontraron errores nuevos), de la más reciente a la más antigua: cuándo empezó, su proyecto y destino, cuántos casos pasaron y la dirección del reporte. Por defecto lista 20, y como máximo 100; `--project` deja solo las de un proyecto.

`report flakes` y `report history` leen las mismas ejecuciones para encontrar los casos que no siempre pasan. Están en [tests intermitentes](/es/guides/flaky-tests/).

### Tendencias, en números

El servicio también calcula tendencias sobre tus ejecuciones, a partir de lo que cada una ya subió. Responde:

- cuántos casos pasaron al primer intento, por día o por ejecución;
- cuánto tarda cada caso (p50 y p95, y cómo cambió);
- cuántos casos fueron intermitentes cada semana;
- qué casos que pasan dejaron de enviar eventos de analítica o encontraron errores nuevos, y en qué commit;

`lynkeus cloud` se lo pide con la clave del proyecto, así que a un agente que usa el MCP de Lynkeus no le hace falta nada más:

```bash
npx lynkeus cloud                                                  # qué ofrece el servicio y los argumentos de cada herramienta
npx lynkeus cloud pass_rate_trend --args '{"by":"run","target":"ios"}'
npx lynkeus cloud case_durations --args '{"branch":"main"}'
npx lynkeus cloud usage
```

Todas aceptan `project` (por defecto este; `"project": ""` para toda la organización), `target`, `branch` y hasta cuándo mirar hacia atrás (`days`, `runs`). La respuesta es una sola línea de JSON. Si el servicio agrega una herramienta, aparece en la lista sin actualizar la CLI. Por MCP es la herramienta `cloud`.

Un cliente MCP como Claude, Claude Code o Cursor también puede leer las ejecuciones de tu organización, con tu sesión y solo en modo lectura, conectándose a `https://lynkeus.io/mcp`. La primera vez, el cliente abre Lynkeus para pedir tu aprobación; puedes desconectarlo en **Members**.

## Problemas frecuentes

**`--screenshots and --video keep what they take in the run directory: add --out <dir>`.** La evidencia necesita dónde guardarse.

**`--push uploads the run directory: add --out <dir>`.** Mismo motivo: `--push` sube lo que escribe `--out`.

**`set LYNKEUS_REPORTS_KEY to an API key of your organization …, or run `lynkeus reports setup` for a key file`.** No hay clave en el entorno ni archivo. Ejecuta `reports setup` o define la variable; en CI, revisa que el secreto esté expuesto en ese paso.

**`no reports key: … the person pastes one after LYNKEUS_REPORTS_KEY= in …`.** El archivo de la clave existe y sigue vacío.

**`the service refused the key (revoked or mistyped)`.** Crea una clave nueva en API keys y pégala sobre la anterior.

**`` run: no cases.jsonl; pass the directory `case run --out` wrote ``.** `report push` recibió una carpeta que no es una ejecución.

**No hay capturas de pantalla en el reporte.** El host no puede tomarlas. Ejecuta esos casos en un simulador o un emulador.

## Siguientes pasos

- [Ejecutar en CI](/es/guides/ci/): subir un reporte en cada pull request.
- [Trazas del backend](/es/guides/backend-traces/): agregar al reporte lo que hizo el servidor.
- [Seguridad](/es/security/): qué conserva el servicio alojado.
