---
title: Referencia del CLI
description: Todos los comandos de Lynkeus y todas sus opciones, agrupados por lo que hacen.
---

Esta página lista cada comando del CLI `lynkeus` con sus argumentos y opciones. Sirve para consultar: si todavía no has usado la herramienta, empieza por [Tu primer test](/es/getting-started/first-test/) y vuelve aquí cuando necesites el nombre exacto de una opción.

El CLI necesita Node 22 o posterior.

Los comandos están agrupados igual que en `lynkeus help`: manejar la app, el sistema operativo, el mapa, las ejecuciones y el host sin pantalla. Al final están los modos de larga duración (`session`, `mcp`) y las opciones globales, que acepta cualquier comando.

## Cómo leer esta página

Un argumento entre `<…>` es obligatorio y uno entre `[…]` es opcional. Una opción que lleva valor lo muestra como `--timeout <ms>`; una que no lo lleva es un interruptor y se puede negar con `--no-<opción>`.

El código de salida dice cómo terminó el comando:

| Código | Qué significa |
|---|---|
| `0` | Hizo lo que le pediste. |
| `1` | Falló: no encontró un elemento, una comprobación no se cumplió o falló un caso. |
| `2` | Está mal llamado: un comando u opción que no existe, un argumento que falta o algo que necesitaba antes, como `--out`. |
| `130` | Interrumpiste `case run` (Ctrl-C o SIGTERM). |

Muchos comandos reciben un **objetivo**: el elemento sobre el que actúan. Se escribe de estas formas.

| Forma | Qué encuentra |
|---|---|
| `#next-button` | El elemento con ese `testID`. |
| `"Continuar"` | Un control (botón o campo) cuya etiqueta es exactamente ese texto y, si no hay, uno que lo contenga. Un párrafo solo coincide por texto exacto. |
| `12` | El elemento con ese índice en el último listado de `lynkeus screen`. |
| `100,200` | Un punto de la ventana, en puntos. |
| `#row[2]` o `Continuar[2]` | La tercera coincidencia de un `testID` o de un texto, contando desde 0. Es lo mismo que `--nth 2`. |

Un elemento tapado solo se elige si no hay otro al que se pueda llegar. Entre dos que empatan gana el último, porque se dibuja encima.

Un objetivo con comillas propias es siempre el texto que está adentro, y nunca una ruta, un índice ni un `testID`: `"12"` no es el elemento de índice 12, y `"Next"` no es la ruta `Next`. Sin comillas, lo que no empieza con `#` ni es un número o un punto también se lee como texto; las comillas hacen falta cuando la forma engaña, sobre todo en `wait` y `see`, donde una palabra con mayúscula inicial es una ruta.

En un paso de un caso, la clave explícita `target:` siempre nombra un elemento: `app.wait: { target: TextField, scroll: true }` espera el texto `TextField`, salvo que la app tenga una ruta con ese nombre. Cuenta como ruta de la app si la declara el grafo de rutas, si la vio una corrida, `screen` o `crawl`, o si es la ruta que está en pantalla (o un navegador que la contiene) cuando empieza el paso. Una ruta que el grafo llama de otro modo y que todavía no apareció se sigue leyendo como texto; para que siempre sea la ruta, escribe `route:Home.Main`. Un valor suelto (`app.wait: TextField`) sigue siendo una ruta.

El shell se queda con las comillas que encuentra, así que hay que protegerlas con otras: `lynkeus wait '"Next"'`. Lo mismo vale para `#`, que algunos shells tratan como comentario: `lynkeus press '#next-button'`.

:::note[Desde 0.3.0]
Antes de la versión 0.3.0, las comillas quedaban dentro del texto buscado, que entonces no coincidía con nada, y una palabra con mayúscula inicial solo podía ser una ruta.
:::

Todos los comandos terminan con código de salida `0` si salieron bien. Cuando un `press`, `wait`, `type`, `swipe` o `nav` falla, Lynkeus imprime además el diagnóstico de [`lynkeus why`](#lynkeus-why).

## Manejar la app

Estos comandos hablan con la app que está corriendo, a través del agente que lleva dentro. Necesitan una app conectada: un build de depuración en un simulador o un emulador, o el host sin pantalla. Un teléfono Android por USB funciona como un emulador; un iPhone físico no está soportado.

### `lynkeus screen`

```bash
lynkeus screen [--tree] [--record] [--all] [--frames] [--verbose]
```

Muestra la ruta, el camino de navegadores y todos los elementos que hay en pantalla. Es el primer comando que conviene ejecutar cuando algo no se comporta como esperabas.

Imprime una línea por elemento: índice, tipo, `#testId`, etiqueta, valor y estado (`~disabled`, `~covered`, `~inert`). Lo que la plataforma no está presentando queda fuera del listado y se cuenta en el encabezado.

| Opción | Qué hace |
|---|---|
| `--tree` | Imprime la pantalla como árbol de significado, sin geometría. Es la forma adecuada para comparar con `diff`. |
| `--record` | Guarda la estructura en `.lynkeus/screens/` y avisa de lo que cambió desde la última lectura. Equivale a definir `LYNKEUS_RECORD_SCREENS=1`. |
| `--all` | Lista también lo que no se está presentando. |
| `--frames` | Añade el centro de cada elemento, en puntos. |
| `--verbose` | Añade al encabezado el número de commits de React y lo que costó la lectura. |

### `lynkeus press`

```bash
lynkeus press <target> [--in <target>] [--nth <n>] [--hold <ms>] [--js] [--settle]
```

Pone un dedo sobre un elemento.

Antes de tocar espera a que el objetivo se quede quieto. En un dispositivo hace algo más: si la pantalla sigue cambiando porque arriba del objetivo está llegando un banner, una imagen o una lista que lo empuja hacia abajo, espera hasta un segundo a que el diseño deje de moverse y vuelve a medir, para que el dedo caiga donde el control termina. Si aun así el control se corre durante el toque, la respuesta lo avisa con `the control moved while it was pressed (from x,y to x,y)`. En ese caso el toque puede no haber abierto nada, o haber abierto otra cosa. La solución es correr `idle` antes de tocar, o poner `app.idle` antes del paso en un caso.

Justo después de un deslizamiento, en un dispositivo, el toque espera además a que la lista termine de frenar. Un toque sobre una lista que todavía se desliza solo la detiene, e iOS no lo entrega como toque.

Si algo tapa el control (`~covered` en `screen`), `press` espera hasta 3 s a que se vaya, por ejemplo una hoja que se está cerrando. Si después sigue tapado, falla y dice qué lo tapa: el toque le llegaría a eso y no al control. Ciérralo antes, o usa `--covered` para tocar igual. El teclado no cuenta, porque `press` lo cierra antes de tocar.

| Argumento | Qué es |
|---|---|
| `target` | El objetivo: `#testId`, `"texto"`, `12` (índice) o `100,200`. |

| Opción | Qué hace |
|---|---|
| `--in <target>` | Entre varias coincidencias, elige la más cercana a este otro objetivo. |
| `--nth <n>` | Elige la coincidencia número `n`, contando desde 0. |
| `--hold <ms>` | Mantiene el dedo ese tiempo. Unos 600 ms son una pulsación larga. |
| `--js` | Llama a `onPress` directamente en lugar de sintetizar un toque. Sirve para comparar, no para arreglar un test. |
| `--covered` | Toca el control aunque algo lo tape. El toque le llega a lo que está encima. |
| `--settle` | Espera a que la app deje de hacer commits y a que nada se mueva en pantalla, y luego la imprime. |

```bash
# El botón "Agregar" de la tarjeta "Blue shirt", no el primero de la lista
lynkeus press '#add-to-cart' --in '"Blue shirt"'
```

### `lynkeus type`

```bash
lynkeus type <text> [target] [--in <target>] [--nth <n>] [--paste] [--submit] [--clear]
```

Escribe en el campo que tiene el foco. Si le das un objetivo, lo toca primero.

| Argumento | Qué es |
|---|---|
| `text` | Lo que se escribe. |
| `target` | Opcional. El campo que se toca antes de escribir. |

| Opción | Qué hace |
|---|---|
| `--in <target>` | Entre varias coincidencias, elige la más cercana a este otro objetivo. |
| `--nth <n>` | Elige la coincidencia número `n`, contando desde 0. |
| `--paste` | Inserta el texto de una vez, en lugar de tecla por tecla. |
| `--submit` | Al terminar pulsa la tecla de retorno (`onSubmitEditing`). |
| `--clear` | Vacía el campo antes de escribir. |

```bash
lynkeus type "1155550123" '#phone-input' --clear --submit
```

### `lynkeus swipe`

```bash
lynkeus swipe [direction] [target] [--distance <pt>] [--from <x,y|objetivo>] [--to <x,y|objetivo>] [--duration <ms>]
```

Arrastra el dedo. Sobre un objetivo, mueve el gesto de ese elemento: un deslizador, una hoja inferior.

El dedo se apoya junto al borde del que se aleja: para llevar un deslizador a la derecha, en su extremo izquierdo. Desde ahí recorre el 60 % de la pantalla, o lo que diga `--distance`, sin salirse de la ventana. Si necesitas elegir los dos extremos, dáselos con `--from` y `--to`: cada uno puede ser un punto o un objetivo, y en ese caso se usa su centro.

| Argumento | Qué es |
|---|---|
| `direction` | Opcional. `up`, `down`, `left` o `right`. Se omite si das `--from` y `--to`. |
| `target` | Opcional. El elemento sobre el que se arrastra. |

| Opción | Qué hace |
|---|---|
| `--distance <pt>` | Cuánto se mueve el dedo sobre un objetivo, en puntos. Por defecto, el 60 % de la pantalla en esa dirección. |
| `--from <x,y\|objetivo>` | Dónde se apoya el dedo. |
| `--to <x,y\|objetivo>` | Dónde se levanta. |
| `--duration <ms>` | Cuánto dura el arrastre. Por defecto `250`. |

### `lynkeus back`

Vuelve atrás como lo haría una persona. Si hay un cajón abierto, primero lo cierra: el de un navegador de cajón de React Navigation; un `Drawer` de `react-native-drawer-layout` que la app dibuja por su cuenta, que se reconoce abierto por sus propias props (`open`, `onClose`, `renderDrawerContent`) y se cierra con su `onClose`, porque su capa cambia en el hilo de la interfaz, donde el árbol no la ve; o un control llamado "Close drawer" o "Close menu". Lo mismo hace con un menú, una hoja inferior o un modal abiertos: los cierra tocando al costado. En ese caso la ruta no cambia y la respuesta dice qué cerró. Si no hay nada abierto, saca la ruta actual de la pila y vuelve a la anterior. No tiene argumentos ni opciones.

### `lynkeus nav`

```bash
lynkeus nav <route> [params]
```

Salta directamente a una ruta. Es un atajo, no una acción de usuario: úsalo para llegar al punto donde empieza un test, no para probar la navegación.

| Argumento | Qué es |
|---|---|
| `route` | El nombre de la ruta, por ejemplo `Settings.Main`. |
| `params` | Opcional. Los parámetros de la ruta, en JSON. Con `{"screen":"Interna"}` abre una pantalla anidada de un navegador. |

Una pantalla de un navegador anidado se puede pedir por su nombre solo: Lynkeus pasa por los navegadores que la contienen, que conoce por el camino en el que una ejecución la vio o por el grafo de rutas. La respuesta trae la pantalla a la que llegó en `route` y los navegadores por los que pasó en `via`.

```bash
lynkeus nav Checkout.Confirm '{"id":"abc"}'
```

### `lynkeus wait`

```bash
lynkeus wait [what] [--in <target>] [--nth <n>] [--anyOf <target>]… [--gone] [--scroll] [--enabled] [--timeout <ms>] [--since <seq>]
```

Espera hasta que aparezca una ruta o un elemento, hasta que se vaya, hasta que aparezca cualquiera de varios objetivos, o una cantidad fija de milisegundos.

| Argumento | Qué es |
|---|---|
| `what` | Una ruta, un objetivo, o un número de milisegundos (`800`). Una palabra con mayúscula inicial (`Settings.Main`) es una ruta, y una con el prefijo `route:` también (`route:index`). Entre comillas propias es siempre un texto: `'"Next"'`. Con `--anyOf` se puede omitir. |

| Opción | Qué hace |
|---|---|
| `--in <target>` | Entre varias coincidencias, elige la más cercana a este otro objetivo. |
| `--nth <n>` | Elige la coincidencia número `n`, contando desde 0. |
| `--anyOf <target>` | Acepta el primero que esté presente de varios objetivos. Se repite la opción, una vez por objetivo. No se combina con `--gone`, porque no queda claro cuál de ellos debería irse. |
| `--gone` | Espera a que el elemento deje de estar en pantalla. |
| `--scroll` | Desplaza la lista más cercana hasta que el elemento esté dentro de la ventana. El arrastre sigue la columna del propio elemento; si cierra un drawer, la espera falla. |
| `--enabled` | Espera además a que el elemento esté habilitado, como el botón de un formulario que depende de sus campos. Que un control reciba toques se espera siempre, con esta opción o sin ella, igual que antes de un toque: si está en una página de un carrusel que todavía se está acomodando, el paso sigue esperando. |
| `--timeout <ms>` | Cuánto espera antes de rendirse. Por defecto `10000`. |
| `--since <seq>` | Una marca de la traza (el número de secuencia que da `lynkeus trace`): una ruta alcanzada después de esa marca cuenta, aunque la app ya se haya ido de ella. |

```bash
lynkeus wait Settings.Main
lynkeus wait '"Next"'
lynkeus wait '#row-25' --scroll
lynkeus wait '#spinner' --gone --timeout 20000
lynkeus wait --anyOf '#welcome' --anyOf '"Try again"'
lynkeus wait '#submit' --enabled
```

### `lynkeus screenshot`

```bash
lynkeus screenshot <file>
```

Guarda en un archivo PNG cómo se ve la pantalla en este momento. Un simulador o un emulador se captura por el sistema operativo. Lynkeus FastSim toma la captura él mismo. El host sin pantalla no dibuja nada que capturar, así que ahí falla.

| Argumento | Qué es |
|---|---|
| `file` | Dónde se escribe el PNG. |

### `lynkeus see`

```bash
lynkeus see <what> [--absent] [--within <ms>]
```

Comprueba que una ruta o un elemento está en pantalla ahora. Si no lo está, termina con código de salida `1`, así que sirve como aserción en un script.

| Argumento | Qué es |
|---|---|
| `what` | Una ruta o un objetivo. Se distinguen como en [`lynkeus wait`](#lynkeus-wait): entre comillas propias es siempre un texto. |

| Opción | Qué hace |
|---|---|
| `--absent` | Comprueba lo contrario: que no está. |
| `--within <ms>` | Le da ese tiempo para aparecer. Por defecto `0`. |

### `lynkeus idle`

```bash
lynkeus idle [--quiet <ms>] [--timeout <ms>] [--after <commit>]
```

Espera hasta que la app deje de hacer commits: los datos llegaron y las animaciones terminaron.

Una pantalla que todavía no empezó a cargar se ve igual que una que ya terminó: las dos están quietas. `--after <commit>` resuelve esa ambigüedad. Le das el número de commits que había antes de lo que esperas que ocurra, y la quietud solo cuenta cuando la app ya pasó de ese número.

| Opción | Qué hace |
|---|---|
| `--quiet <ms>` | Cuánto tiempo sin commits cuenta como quieto. Por defecto `300`. |
| `--timeout <ms>` | Cuánto espera antes de rendirse. La respuesta dice si se aquietó o no. Por defecto `5000`. |
| `--after <commit>` | Un número de commits anterior: la quietud solo cuenta cuando la app lo superó. |

Una pantalla con un reloj o una cuenta regresiva nunca se aquieta, y `idle` lo dice en su respuesta. Eso es información, no un error. Si tu app tiene controles así, decláralos en [`live`](/es/reference/configuration/).

### `lynkeus requests`

```bash
lynkeus requests [--last <n>]
```

Lista las peticiones HTTP que hizo la app: método, ruta, estado y duración en milisegundos. Las cabeceras y los cuerpos no se guardan salvo que un driver los pida, como hace `case run` cuando la ejecución conserva evidencia, y aun así los valores que parecen secretos quedan ocultos.

Una petición que respondió una regla de [`lynkeus mock`](#lynkeus-mock) y no el servidor lleva al final `(mocked)`, tanto si la regla contestó como si perdió la respuesta. Así se distingue lo que hizo tu backend de lo que armaste tú. Si un `--patch` cambió la respuesta, lleva `(patched)`.

| Opción | Qué hace |
|---|---|
| `--last <n>` | Cuántas mostrar. Por defecto `30`. |

### `lynkeus trace`

```bash
lynkeus trace [--since <seq>] [--last <n>]
```

Muestra lo que pasó en la app, en orden: rutas, peticiones, cambios en los stores, toques y comandos. Las peticiones que respondió un mock llevan `(mocked)`, igual que en `lynkeus requests`.

De un cambio en un store verás qué claves de primer nivel cambiaron, con valores cortos: un objeto aparece como su tamaño, un texto se corta a los 80 caracteres y una clave con nombre de secreto (`token`, `password`, `session`) queda en `…`. Para ver el estado entero de un store está `lynkeus call stores '{"name":"…"}'`, que también oculta los secretos.

| Opción | Qué hace |
|---|---|
| `--since <seq>` | Solo lo posterior a ese número de secuencia, tomado de un `trace` anterior. |
| `--last <n>` | Cuántos eventos mostrar. Por defecto `60`. |

### `lynkeus call`

```bash
lynkeus call <command> [params]
```

Ejecuta un comando que la app registró con `qa.register`, como `reset` o `busy`. La [API del agente](/es/reference/agent-api/) explica cómo registrarlos.

| Argumento | Qué es |
|---|---|
| `command` | El nombre del comando. |
| `params` | Opcional. Sus parámetros, en JSON. |

```bash
lynkeus call reset
lynkeus call stores '{"name":"session"}'
lynkeus call events '{"clear":true}'
```

### `lynkeus hello`

Muestra lo que la app dijo de sí misma al conectarse: plataforma, versión del agente, si tiene toques nativos y qué comandos registró. No tiene argumentos ni opciones.

### `lynkeus launch`

```bash
lynkeus launch [bundleId] [--clean]
```

Vuelve a abrir la app y espera a que el agente se conecte.

| Argumento | Qué es |
|---|---|
| `bundleId` | Opcional. El identificador de la app. También se puede dar con `--app` o en la configuración. |

| Opción | Qué hace |
|---|---|
| `--clean` | Ejecuta antes el comando `reset` de la app, si está conectada. |

### `lynkeus why`

```bash
lynkeus why [target] [--route <Route>] [--on <lane>] [--case <id>] [--run <run>]
```

Explica por qué falló lo último que intentaste. Lee la pantalla, las últimas peticiones y la traza, y les aplica una serie de reglas: el objetivo está tapado, la sesión venció, el backend respondió 500. Las reglas sobre el backend (5xx, 401, 403, 429) leen solo lo que el servidor respondió: una respuesta que dio un mock tuyo no se le atribuye al backend.

Se ejecuta solo después de un `press`, `wait`, `type`, `swipe` o `nav` que falla. Si le dices qué buscabas, la respuesta es más precisa. Lo que buscas se lee en una app viva (con `--on ios` o `android` y la app de la otra plataforma conectada, se lee la de la plataforma pedida y la respuesta va encabezada con el carril de esa app, no con el de la conectada; si no hay ninguna conectada, lo dice); con `--on` un host que la corrida ya apagó, la respuesta lo dice y da la falla que esa corrida guardó.

Sin argumentos, `why` se ocupa del último caso que falló en el `case run` más reciente, sin importar dónde corrió: en un host de FastSim, en el host headless o en un simulador, emulador o teléfono. La respuesta empieza por ese carril (`[FastSim iOS]`) y muestra lo que la corrida leyó en el momento del fallo; el host que levantó la corrida ya no existe cuando preguntas. Si después de la corrida diste un comando tú (`press`, `wait`), `why` vuelve a hablar de ese comando y de la app conectada. Si la última corrida no tuvo fallos, lo dice, en vez de rescatar un fallo anterior.

Un servidor MCP lo comparten todos los agentes de una sesión, subagentes incluidos. Por eso "la última corrida" puede ser la de otro agente. Con `--case <id>` (`case` por MCP), `why` explica la última falla de ese caso en cualquier corrida que el proceso tenga guardada, y `--on` la limita a un carril. Si el caso pasó la última vez que corrió, la respuesta lo dice y sugiere `--run` para mirar la corrida en la que falló.

Con `--run <run>`, `why` lee una corrida anterior desde lo que dejó escrito: el nombre de una carpeta de `.lynkeus/runs` o la carpeta que se pasó en `--out`. Toma el último caso que falló en esa corrida (o, con `--case`, el último intento fallido de ese caso) y muestra lo que la corrida guardó: la pantalla, las peticiones, los errores de la app y el motivo. Sirve aunque el servidor MCP se haya reiniciado, y para una corrida que lanzó otro proceso.

Si lo que falta es un importe (`$500`) y en pantalla hay otro en la misma moneda, `why` nombra el más cercano: `"$500" is not on screen; "$50.00001738" (#balance) is (the amount may have changed)`. Una pantalla que muestra algo así recibió sus datos, de modo que ahí no se proponen los errores propios de la app como causa más probable.

Cuando un texto desapareció y nada en pantalla se le parece (`"Log Out"` pasó a `"Sign Out"`), `why` ofrece los controles del mismo tipo que son nuevos en la pantalla, primero el más cercano a donde estaba el anterior si Lynkeus guardó su marco (`.lynkeus/screens`): `maybe it is now: "Sign Out" (button, same place)`.

Si el control que se buscaba ya no está y en pantalla hay un `testID` que difiere en pocas letras (`#activity-button` en lugar de `#activities-button`), o su texto cambió, eso va primero en la respuesta (`the testID may have been renamed`), antes que cualquier error que la app haya reportado mientras tanto. Antes, un error sin relación con el paso se quedaba con la primera línea.

`why` le echa la culpa a una petición fallida solo si tiene que ver con la pantalla. Si falló antes de que la app llegara ahí (antes del último cambio de ruta o del toque que la llevó), la nombra como probablemente ajena, para no culpar a una llamada de una pantalla anterior.

Antes que las peticiones van los errores que reportó la propia app: un `console.error` con pinta de excepción (`TypeError`, `Cannot read property`, `is not a function`) o un evento de error mandado a un SDK de errores o de analítica (`Error: …`, `captureException`). Si la app reportó uno y todas las peticiones fallidas son 4xx, esas respuestas aparecen después, como algo que el backend rechazó y no como la causa: una pantalla que revienta con sus datos casi nunca falla por una llamada rechazada.

Si el caso que falló cambió desde la última vez que pasó en ese carril, la respuesta empieza por ahí: la fecha de esa pasada, la versión vieja y la nueva del caso, y cada paso que se editó, se agregó o se quitó (`step 4 was app.press: "#next", now app.press: "#continue"`). Si los pasos se leen igual, lo que cambió es una macro que el caso usa. `case run` muestra lo mismo debajo de la falla.

| Argumento | Qué es |
|---|---|
| `target` | Opcional. Lo que esperabas encontrar: una ruta o un objetivo. |

| Opción | Qué hace |
|---|---|
| `--route <Route>` | La ruta que esperabas. |
| `--case <id>` | Explica la última falla de ese caso, de cualquier corrida guardada, en lugar de la de la última corrida. |
| `--run <run>` | Explica una falla de una corrida anterior leyendo su carpeta: un nombre dentro de `.lynkeus/runs` o una ruta. Con `--case`, la falla de ese caso en esa corrida. |
| `--on <lane>` | Qué carril explicar: `ios`, `android`, `fastsim:ios`, `fastsim:android` o `headless`. Sirve cuando la corrida pasó por varios, o cuando dos apps comparten el puerto. |

Las reglas que aplica están en [Solución de problemas](/es/troubleshooting/).

### `lynkeus lint`

```bash
lynkeus lint [--strict] [--no-contrast] [--save <file>] [--baseline <file>]
```

Revisa la pantalla actual y avisa de controles sin etiqueta, objetivos táctiles pequeños, texto con poco contraste, claves de traducción sin traducir, elementos tapados o recortados y `testID` repetidos. La guía [Lint y contraste](/es/guides/lint-and-contrast/) explica cada regla.

| Opción | Qué hace |
|---|---|
| `--strict` | Termina con código `1` ante cualquier advertencia. |
| `--no-contrast` | Desde 0.3.0. Omite la medición del contraste del texto contra su fondo, que requiere tomar una captura de pantalla. |
| `--save <file>` | Guarda los hallazgos de esta pantalla en un archivo de referencia. |
| `--baseline <file>` | Imprime solo lo que es nuevo respecto de un archivo de referencia. Si no la das, se usa `lintBaseline` de la configuración. |

Contra el archivo de referencia, un hallazgo se reconoce por su regla, su `testID` y aquello de lo que trata, no por su mensaje: un área de toque que pasó de 32 a 30 puntos no es un hallazgo nuevo. Un archivo guardado antes de la versión 0.3.0 sigue comparando por el mensaje; guárdalo otra vez con `--save` para obtener el comportamiento nuevo.

### `lynkeus perf`

```bash
lynkeus perf [--since <seq>] [--last <n>]
```

Resume el rendimiento por pantalla: peticiones al llegar, tiempo hasta aquietarse, errores, bloqueos y la llamada más lenta.

| Opción | Qué hace |
|---|---|
| `--since <seq>` | Solo lo posterior a ese número de secuencia de la traza. |
| `--last <n>` | Solo los últimos `n` eventos de la traza. |

### `lynkeus profile`

```bash
lynkeus profile [action]
```

Muestra cuánto tiempo pasó React renderizando, por ruta. Lo mide el `Profiler` que monta `auto()`.

| Argumento | Qué es |
|---|---|
| `action` | Opcional. `start` borra lo anterior y empieza a grabar; `stop` informa y detiene. Sin argumento, informa lo grabado hasta ahora. |

La grabación está apagada hasta que la inicias, así que una app que nunca la pide no paga nada.

### `lynkeus init`

```bash
lynkeus init [--no-install] [--no-skill] [--targets <proposed|lista>]
```

Prepara el proyecto para Lynkeus, sea de React Native o de Expo: instala el agente, lo monta desde el punto de entrada de la app y crea el token del proyecto. También le dice a Metro que no mire `.lynkeus/` (`resolver.blockList` en `metro.config.js`, que crea si es una app Expo que no tiene): Lynkeus escribe ahí mientras la app corre, y si Metro lo vigila aparece "Refreshing..." sobre la app. Reinicia Metro después. Se puede ejecutar de nuevo sin riesgo: solo cambia lo que falta.

| Opción | Qué hace |
|---|---|
| `--no-install` | No agrega `lynkeus-agent` a la app; solo lo monta. |
| `--no-skill` | No instala el skill de Lynkeus ni sus subagentes. `LYNKEUS_NO_SKILL=1` tiene el mismo efecto. |
| `--targets <proposed\|lista>` | Escribe `cases.targets`: los propuestos, o una lista como `headless,ios`. Sin esta opción, si no hay ninguno declarado, `init` solo los propone: dónde tiene que pasar un caso lo decide la persona. |

Lo que hace depende del proyecto:

| Proyecto | Qué cambia |
|---|---|
| React Native | Agrega `auto({ token: process.env.LYNKEUS_TOKEN })` a `index.js`, `index.tsx` o `index.ts`, después del último `import`. Agrega además el plugin `lynkeus-agent/babel` a `babel.config.js` o `babel.config.cjs`. |
| Expo con un punto de entrada propio | Agrega `auto({ token: process.env.EXPO_PUBLIC_LYNKEUS_TOKEN })` a ese archivo, y escribe el token en `.env.local` como `EXPO_PUBLIC_LYNKEUS_TOKEN`. No toca la configuración de Babel. |
| Expo con expo-router | Escribe un `index.js` que monta el agente y después carga el enrutador, y apunta `main` de `package.json` a ese archivo. |

El agente se instala con el gestor de paquetes del proyecto (el del archivo de bloqueo que encuentre; en Expo, `npx expo install`). Como el agente trae código nativo, hay que compilar la app de nuevo después, y arrancar Metro con `--reset-cache`.

Una versión preliminar de Lynkeus siempre es más nueva que la antigüedad mínima que pide Yarn (`npmMinimalAgeGate`), así que Yarn la rechaza. Cuando eso pasa con la versión preliminar de este mismo CLI, `init` agrega `lynkeus-agent` y `lynkeus-headless` a `npmPreapprovedPackages` en `.yarnrc.yml`, sin tocar el resto del archivo, vuelve a instalar y avisa qué cambió. La excepción vale solo para esos dos paquetes. Conviene subir el archivo al repositorio para que CI también pueda instalarlos. Con una versión normal, o con otro gestor de paquetes, `init` no cambia nada y te dice qué excepción agregar.

El token queda en `.lynkeus/token`, fuera de git. El CLI, el servidor MCP y el plugin de Babel lo leen de ahí, así que no hace falta definir `LYNKEUS_TOKEN` en cada terminal; si la variable existe, gana sobre el archivo.

Imprime una línea por cada cosa que hizo o que te toca hacer. En una app de React Native:

```text
added auto() to index.js
made a token for this project in .lynkeus/token; the CLI, the MCP server and the app all read it
git: .lynkeus/.gitignore keeps the token out, with runs, caches and the route map, so `git status` showing .lynkeus/ as new is expected; nothing to add to the root .gitignore
     commit: .lynkeus/.gitignore now, and lynkeus.config.json, the cases folder and .lynkeus/snapshots, funnels and lint as they appear
added lynkeus-agent/babel to babel.config.js
restart Metro with --reset-cache so the bundle picks the token up; LYNKEUS_TOKEN in the environment still wins over the file
```

No repite un cambio que ya está: `index.js already mounts the agent`, `babel.config.js already has lynkeus-agent/babel`. Si no encuentra la configuración de Babel o no reconoce su forma, no la modifica y lo pide: `add 'lynkeus-agent/babel' to the plugins in babel.config.js, so the app can read LYNKEUS_TOKEN`.

El plugin es lo que hace llegar el token a una app de React Native. Lo explica la [API del agente](/es/reference/agent-api/#el-token-tiene-que-llegar-a-la-app).

Por último deja el skill de Lynkeus en `.claude/skills/lynkeus` y dos subagentes de Claude Code, `lynkeus-setup` y `lynkeus-runner`, en `.claude/agents`, igual que [`lynkeus skill install`](#lynkeus-skill-install). Conviene sumar ambas carpetas al repositorio.

### `lynkeus status`

```bash
lynkeus status [--offline]
```

Dice qué tiene el proyecto de Lynkeus y qué le falta: el agente como dependencia e instalado, que la app lo monte, el plugin de Babel (en React Native), el token, una app conectada, el host sin pantalla, los casos y los reportes. Con una clave (`LYNKEUS_REPORTS_KEY` o `.lynkeus/reports.env`), una llamada comprueba que el servicio la acepta y que el plan de la organización admite este proyecto, y si no, dice por qué. Nunca imprime la clave. También dice si CI ejecuta los casos y, con `gh`, cómo terminó la última vez. Es lo primero que conviene ejecutar en un proyecto que no conoces: cada línea que falla dice qué la arregla. Si la app conectada corre en un host de Lynkeus FastSim, la línea lo aclara (`an app is attached (ios, on a FastSim iOS host, port 8123)`), para que nadie piense que hay un simulador abierto. Si Lynkeus FastSim está instalado, sin `--offline` le pregunta a lynkeus.io si puede usarse: si la organización no lo tiene habilitado, o no hay con qué iniciar sesión, lo dice con el motivo y no lo recomienda. Si FastSim no está instalado, le pregunta a lynkeus.io, una vez por día, si la organización con la que iniciaste sesión (o la de la clave) lo tiene. Según la respuesta, dice que tu organización lo tiene y da el comando para instalarlo, o que no lo tiene habilitado. Si no hay sesión ni clave, avisa que desde acá no se sabe y que `lynkeus login` le permite preguntar. Además, solo recomienda FastSim si los destinos declarados del proyecto lo incluyen.

| Opción | Qué hace |
|---|---|
| `--offline` | Revisa solo los archivos; no espera a que haya una app conectada. |

Si hay más de una app llamando al puerto (por ejemplo, el build de desarrollo del simulador de iOS y el del emulador de Android), la línea de la app conectada las nombra a todas, cada una con su dispositivo, y aclara cuál maneja esta sesión, a cuál rechaza mientras tanto y cómo pasar a la otra: `case run --on android` o `why --on android`, o cerrar la app que está conectada para que entre la otra.

La línea muestra el bundle id de la app cuando el agente lo informa. Si la app corre en un simulador, emulador o teléfono con un build que no trae el módulo nativo de Lynkeus (porque instalaron otro build encima del que hizo `setup`, o porque se compiló antes de agregar `lynkeus-agent`), este chequeo falla y da el comando para recompilarla. `case run` también la rechaza, en vez de confundirla con el host sin pantalla.

Sin `--offline`, también revisa el Metro del puerto 8081 (o de `RCT_METRO_PORT`): si sirve otro proyecto, por ejemplo otro worktree del mismo repositorio, aparece una línea en rojo, porque una app que abras ahora cargaría el JavaScript de ese proyecto. El Metro de la CLI de React Native avisa qué carpeta sirve; el de Expo no lo dice, así que en ese caso no se revisa. Tampoco se revisa si los targets del proyecto (`cases.targets`) son solo FastSim o headless: ninguno de los dos carga la app desde Metro.

Cada línea empieza con `✓` si se cumple, con `✗` si falta algo necesario o con `○` si falta algo opcional. Las `✗` y las `○` terminan con la solución tras un guion largo.

Después viene **Where cases can run on this machine**: dónde pueden correr los casos en esta máquina. Muestra los simuladores de iOS encendidos, los emuladores y teléfonos Android que lista `adb devices`, si la app puede correr sin pantalla y si Lynkeus FastSim está instalado. La última línea recomienda qué usar en el día a día y qué usar en CI.

Sin `--offline`, `status` hace dos cosas más. Ejecuta `adb reverse tcp:<puerto> tcp:<puerto>` en cada emulador Android, o solo en el dispositivo que nombraste (`--device`, `LYNKEUS_DEVICE` o `device` en `lynkeus.config.json`), para que la app llegue a Lynkeus también por `localhost`. Un teléfono conectado por adb que nadie nombró queda intacto, y su línea explica cómo nombrarlo. Y en una app con `expo-dev-client` marca como vista la pantalla de bienvenida del menú de desarrollo y oculta su botón flotante, en cada simulador y emulador donde la app está instalada: las dos son vistas nativas que tapan la app y ningún paso puede tocar. El cambio vale desde el próximo arranque de la app. Lo mismo pasa una vez cuando una app se conecta desde un simulador o un emulador.

### `lynkeus setup`

```bash
lynkeus setup [--platform <nombre>] [--device <nombre>] [--rebuild] [--targets <proposed|lista>]
```

Deja una app conectada partiendo de cero, con un solo comando. Es lo que un agente de IA debería llamar en vez de compilar, levantar Metro y usar `simctl` o `adb` desde su terminal. Hace esto, en orden:

1. **`init`**, si [`lynkeus status`](#lynkeus-status) ve que al proyecto le falta el agente. Lo que contesta `init` queda completo en `.lynkeus/runs/setup/init.txt`. Si el gestor de paquetes no pudo instalar `lynkeus-agent`, la línea trae el error que dio. Un caso común es la antigüedad mínima de versiones que exige el proyecto (`npmMinimalAgeGate` en Yarn, `minimumReleaseAge` en pnpm y Bun, `min-release-age` en npm), que deja afuera una versión de Lynkeus recién publicada: entonces la línea dice qué excepción acepta ese gestor para los paquetes de Lynkeus, o que uses una versión anterior.
2. **El dispositivo**, por plataforma. Las plataformas salen de `--platform`; si no lo pasas, de los `ios` y `android` que haya en `cases.targets`; y si tampoco, de las que compila la app (iOS solo en una Mac). Usa un simulador encendido o un emulador o teléfono conectado, y prefiere el que nombran `--device` o la configuración. Si no hay ninguno, enciende únicamente el que nombra el proyecto: `device` (nombre o UDID de un simulador) o `avd` (un emulador) en `lynkeus.config.json`, o `--device`. `init` no crea `lynkeus.config.json`: si quieres usar esas claves, crea el archivo tú; si no, pasa `--device`. Cuando no tiene nada que encender, la respuesta nombra los simuladores o AVD que hay en la máquina. Avisa qué encendió y con qué comando apagarlo. Nunca borra los datos de un dispositivo.
3. **Metro**, si nadie responde en el puerto 8081 (o en `RCT_METRO_PORT`): `npx expo start --dev-client` o `npx react-native start`, con la caché limpia cuando `init` acaba de cambiar la app. Su log queda en `.lynkeus/runs/setup/metro.log`. Si ya había un Metro corriendo antes de que `init` cambiara la app, `setup` se detiene y te pide cerrarlo: ese Metro le daría a la app un bundle sin el token. También se detiene si el Metro que responde sirve otro proyecto (otro worktree, por ejemplo) y dice qué carpeta sirve, porque la app cargaría ese código: ciérralo o dale a esta app su propio puerto con `RCT_METRO_PORT`. Un Metro que sirve la carpeta de arriba (la raíz de un monorepo) se acepta.
4. **La compilación de desarrollo**, con el comando del propio proyecto: `npx expo run:ios --device <udid> --no-bundler`, `npx expo run:android --device <avd> --no-bundler`, `npx react-native run-ios --udid <udid> --no-packager` o `npx react-native run-android --deviceId <serie> --no-packager`. El log va a `.lynkeus/runs/setup/build-<plataforma>.log`. Si la app no compila con lo de siempre (usa un scheme `Dev`, una variante `devDebug`, un script propio o variables de entorno), se lo dices con [`build`](/es/reference/configuration/#compilación-de-desarrollo) en `lynkeus.config.json`. Si la última compilación que hizo `setup` sigue instalada y no cambió nada de lo que la afecta (las dependencias, `app.json`, `.env.local`, la clave `build`), abre esa en lugar de compilar; con `--rebuild` compila igual. Si `setup` nunca compiló para esa plataforma pero la app ya está instalada desde una compilación del propio proyecto, primero la abre, y si se conecta se queda con ella. Cuando falla la compilación de una app con varios schemes compartidos o varios product flavors, la respuesta los nombra, junto con la clave de `build` que elige uno y los scripts del proyecto que también sirven. Si `pod install` o la compilación modifican archivos del repositorio, como `ios/Podfile.lock`, la línea de la compilación los nombra para que decidas si los conservas o los reviertes. `pod install` corre solo cuando faltan los Pods o no coinciden con el lockfile.
5. **Abrir la app y esperar que se conecte**. La compilación ya abre la app; si en dos minutos no se conectó, `setup` la abre una vez más y vuelve a esperar. Si sigue sin conectarse, revisa si hay un proceso de la app corriendo en el dispositivo; si no lo hay, lo dice (la app no arrancó o se cerró apenas abrió) en lugar de darla por abierta.
6. **`status`**. Al final de la respuesta van sus líneas con `✗` y su recomendación; la salida entera queda en `.lynkeus/runs/setup/status.txt`.

Si la app de esa plataforma ya está conectada, se salta la compilación y el arranque, así que repetir `setup` sale barato. Responde con una línea por paso. Cuando un paso falla, trae las últimas líneas del log que explican el error (hasta 15) y la ruta del log. Por MCP, los pasos largos mandan notificaciones de progreso a los clientes que las piden.

| Opción | Qué hace |
|---|---|
| `--platform <nombre>` | `ios`, `android` o las dos (repite la opción o sepáralas con comas). |
| `--device <nombre>` | Solo con una plataforma. El simulador (nombre o UDID), el emulador (nombre del AVD o número de serie de `adb`) o el teléfono (número de serie). Si es un simulador o un AVD y no está encendido, lo enciende. |
| `--rebuild` | Compila aunque la última compilación de `setup` esté instalada. |
| `--targets <proposed\|lista>` | Escribe `cases.targets`, una vez que la persona dijo dónde tienen que pasar los casos. Sin esta opción, `setup` solo los propone, igual que `status`. |

### `lynkeus setup guide`

```bash
lynkeus setup guide [paso] [--choose <opción>] [--offline]
```

Dice qué falta para que el proyecto pueda correr casos y lleva la configuración paso a paso. Los pasos son `app`, `backend`, `data` (datos de prueba), `sign-in` (inicio de sesión), `targets` (dónde tienen que pasar los casos), `case` (el primer caso), `reports` y `ci`; los dos últimos son opcionales. En MCP es la herramienta `setup_guide`.

Si no nombras un paso, muestra la lista y desarrolla el primero que falta: lo que ya se ve en el proyecto, qué preguntarle a la persona, las opciones con sus ventajas y su costo, y cómo se comprueba. De los archivos `.env` solo muestra nombres de variables y servidores, nunca valores. Elegir una opción no da el paso por hecho: hace falta la prueba, por ejemplo que el backend conteste o que un caso haya pasado.

| Opción | Qué hace |
|---|---|
| `--choose <opción>` | Guarda la respuesta de la persona en la clave [`setup`](/es/reference/configuration/#respuestas-de-la-guía-setup) de `lynkeus.config.json` y dice cómo seguir. |
| `--offline` | No comprueba si el backend contesta. |

### `lynkeus guide`

```bash
lynkeus guide [tema] [sección]
```

Muestra una sección del skill de Lynkeus. Los temas son `capabilities`, `cases`, `coverage`, `targets`, `evidence`, `ci`, `determinism` y `troubleshooting`. Con solo el tema, lista sus secciones, una por línea; con tema y sección, imprime esa sección y nada más, por ejemplo `lynkeus guide targets headless`. Sin argumentos, muestra el índice: el camino barato para escribir un caso y las secciones de cada tema. Por MCP es la herramienta `guide`, pensada para los clientes que no cargan skills. Más detalles en [Agentes de IA](/es/guides/ai-agents/#el-skill-de-lynkeus).

### `lynkeus skill install`

```bash
lynkeus skill install [--force]
```

Instala el skill de Lynkeus en `.claude/skills/lynkeus` y los subagentes `lynkeus-setup` y `lynkeus-runner` en `.claude/agents`, o los lleva a la versión de esta CLI. [`lynkeus init`](#lynkeus-init) también lo hace. Lynkeus anota qué archivos escribió y con qué contenido: los del skill en `.lynkeus-skill.json`, los de los subagentes en `.claude/agents/.lynkeus-agents.json`. Si alguno cambió o ya no está, o si no lo escribió Lynkeus, deja esa parte como está y lo avisa. Más en [Subagentes para el trabajo de rutina](/es/guides/ai-agents/#subagentes-para-el-trabajo-de-rutina).

| Opción | Qué hace |
|---|---|
| `--force` | Reemplaza el skill y los subagentes aunque alguien haya cambiado sus archivos. |

## Sistema operativo (`os`)

Estos comandos entregan a la app lo que normalmente viene de afuera: enlaces, el reloj, los sensores, la red. Algunos solo funcionan en el host sin pantalla, donde la capa nativa está simulada; otros solo en un simulador, donde Lynkeus actúa desde afuera de la app. Cada uno lo indica.

Varios aceptan también una forma corta sin `os`, que se señala en cada comando.

### `lynkeus os deeplink`

```bash
lynkeus os deeplink <url>
```

Abre una URL en la app, tal como se la entregaría el sistema. Funciona en el host sin pantalla y en un dispositivo. Forma corta: `lynkeus deeplink`.

| Argumento | Qué es |
|---|---|
| `url` | Por ejemplo `myapp://pay/abc` o `https://…`. |

### `lynkeus os notification`

```bash
lynkeus os notification [--data <json>] [--title <text>] [--body <text>] [--url <url>] [--id <id>] [--cold]
```

Hace de cuenta que la persona tocó una notificación push. Si la app está corriendo, el agente dispara el evento de apertura en cada librería de notificaciones que la app usa (React Native Firebase messaging, expo-notifications, notifee, PushNotificationIOS), responde cuáles lo oyeron y falla si ninguna está escuchando todavía. Con `--cold` el toque es el que abre la app: el host se guarda la notificación, la app arranca de nuevo y la llamada de cada librería que pide la notificación inicial la devuelve una vez. `--cold` solo existe en headless y en Lynkeus FastSim. Dentro de un caso se escribe `app.notification`. Forma corta: `lynkeus notification`.

| Opción | Qué es |
|---|---|
| `--data <json>` | Las claves propias del payload, las que lee el handler de la app. |
| `--title`, `--body` | El texto de la notificación. |
| `--url <url>` | Un enlace que trae: se abre como cuando el sistema le pasa un enlace a la app; con `--cold`, es la URL de arranque. |
| `--id <id>` | Si no se da, se inventa uno. |
| `--cold` | El toque arranca la app. |

### `lynkeus os appstate`

```bash
lynkeus os appstate <state> [--app <bundleId>]
```

Cambia el estado de la app, y quienes escuchan `AppState` se enteran. Pasar a `background` y luego a `active` muestra qué se vuelve a pedir o qué se bloquea al volver. Forma corta: `lynkeus appstate`.

En el host sin pantalla lo responde el propio host. En un simulador o un emulador lo hace el sistema de verdad: manda la app al fondo y, con `active`, la trae de vuelta y espera a que el agente se conecte otra vez.

| Argumento | Qué es |
|---|---|
| `state` | `active`, `background` o `inactive` (este último, solo en el host sin pantalla). |

| Opción | Qué hace |
|---|---|
| `--app <bundleId>` | La app que se trae de vuelta en un simulador o un emulador. Por defecto, la de la configuración. |

### `lynkeus os network`

```bash
lynkeus os network <state>
```

Solo sin pantalla. Simula el modo avión: las peticiones fallan, los sockets abiertos se cortan y quienes escuchan `NetInfo` se enteran. Forma corta: `lynkeus network`.

| Argumento | Qué es |
|---|---|
| `state` | `off` u `on`. |

### `lynkeus os clock`

```bash
lynkeus os clock [--now <iso>] [--advance <ms>] [--reset] [--settle]
```

Sin pantalla y en Lynkeus FastSim. Cambia lo que responde `Date`; con `--advance` adelanta el reloj y ejecuta los temporizadores que vencen, y con `--settle` termina lo que está pendiente. Forma corta: `lynkeus clock`.

| Opción | Qué hace |
|---|---|
| `--now <iso>` | Fija la hora. |
| `--advance <ms>` | Adelanta el reloj y ejecuta todos los `setTimeout` y `setInterval` que vencen dentro de ese lapso. |
| `--reset` | Vuelve al reloj real. |
| `--settle` | Ejecuta todo lo pendiente hasta que no quede nada, sin dejar pasar el tiempo. Se aplica después de las opciones anteriores. |

```bash
lynkeus os clock --now 2027-01-01T00:00:00Z
lynkeus os clock --advance 5000 --settle
```

**`--advance`** se comporta como `jest.advanceTimersByTime`. El reloj avanza esos milisegundos y se ejecuta cada `setTimeout` y `setInterval` que vence dentro de ellos, por orden de vencimiento y cada uno en su propia hora: dentro del callback `Date` responde ese instante, y un temporizador que programe después cuenta desde ahí. Un `setTimeout` de cinco segundos se dispara con `--advance 5000` y sigue pendiente con `--advance 4000`; un intervalo de un segundo corre tres veces con `--advance 3500`. No se espera nada. Lo que un callback pone en marcha con promesas (un `.then`, un `await`) corre antes que el siguiente temporizador, y los `requestAnimationFrame` que caen en el lapso también corren. `--now` y `--reset` van antes y solo mueven lo que responde `Date`: nunca ejecutan un temporizador.

La respuesta de `--advance` trae dos campos:

| Campo | Qué dice |
|---|---|
| `advancedMs` | Cuánto avanzó el reloj. En Lynkeus FastSim, con `--settle`, cuenta todo lo que se movió el reloj virtual en el comando. |
| `nextDueMs` | Milisegundos que faltan para el próximo temporizador tras el avance, o `null` si no hay ninguno. |

Un temporizador que se vuelve a programar tan rápido como corre (un `setInterval` de 1 ms durante una hora, un `setTimeout` que se llama a sí mismo sin espera) mantendría abierto el lapso para siempre, así que el avance se detiene tras 100 000 ejecuciones y falla con un error que dice hasta dónde llegó. Avanza en tramos más cortos o limpia antes ese temporizador. `--reset` devuelve `Date` al reloj real pero no deshace los temporizadores que ya corrieron; en Lynkeus FastSim el reloj virtual no retrocede, y el reinicio solo quita el desfase que puso `--now`. Un Lynkeus FastSim o un `lynkeus-headless` anteriores a este cambio solo mueven `Date` con `--advance`, y el comando falla diciéndolo. Un simulador o un emulador no tiene el comando `clock`, así que ahí `--advance` como paso de un caso queda `unsupported`.

**`--settle`** ejecuta lo que está pendiente en este instante (microtareas, temporizadores que ya vencieron, renders en cola) hasta que no queda nada, y ahí se detiene. No espera lo que vence más adelante: un `setTimeout` de diez segundos sigue pendiente. La respuesta cuenta qué pasó:

| Campo | Qué dice |
|---|---|
| `settled` | `true` si no quedó nada por ejecutar. `false` si algo se vuelve a programar solo, como un ciclo de `requestAnimationFrame`, y nunca se calma. |
| `inFlight` | Cuántas peticiones espera todavía la app. `--settle` no las espera. |
| `nextDueMs` | Cuántos milisegundos faltan para el próximo temporizador, o `null`. |
| `advancedMs` | Cuánto avanzó el reloj. En Lynkeus FastSim vale `0` con un `--settle` solo: el reloj virtual no se movió. |

La diferencia con [`idle`](#lynkeus-idle) es que `idle` espera a que la pantalla deje de cambiar y por eso deja pasar el tiempo: en Lynkeus FastSim el reloj virtual corre mientras espera, y un aviso o un carrusel pueden aparecer y desaparecer. `--settle` deja el reloj donde está. Sirve después de `--advance`, para ver qué causa exactamente ese tiempo, o después de un toque, para pasar el trabajo que desencadena sin llegar a lo que viene después.

En el host sin pantalla el tiempo no se puede detener, porque los temporizadores también corren en tiempo real: `--settle` da unas vueltas cortas al bucle de eventos y termina cuando la pantalla lleva tres seguidas sin cambiar. Un simulador o un emulador no tiene el comando `clock`: como paso de un caso (`app.clock: { settle: true }`) queda `unsupported`, y desde la línea de comandos responde `Unknown method`. Un Lynkeus FastSim o un `lynkeus-headless` anteriores a esta opción responden sin `settled`, y el comando falla diciéndolo.

### `lynkeus os biometrics`

```bash
lynkeus os biometrics [--available <kind>] [--next <success,fail,cancel>] [--fallback <outcome>]
```

Define qué sensor hay y qué responden las próximas solicitudes de autenticación. Forma corta: `lynkeus biometrics`.

En el host sin pantalla sirve todo. En un simulador de iOS solo funciona `--available`, que inscribe o quita Face ID o Touch ID; lo que responden las solicitudes (`--next`, `--fallback`) lo decide la persona frente al dispositivo, y en un caso ese paso queda como no compatible.

| Opción | Qué hace |
|---|---|
| `--available <kind>` | `FaceID`, `TouchID` o `none`. |
| `--next <success,fail,cancel>` | Los resultados de las próximas solicitudes, en orden y separados por comas. |
| `--fallback <outcome>` | Qué responde una solicitud de respaldo. |

```bash
lynkeus os biometrics --available FaceID --next fail,success
```

### `lynkeus os scan`

```bash
lynkeus os scan <value> [--type <qr|ean13|…>]
```

Solo sin pantalla. Entrega un valor al lector de códigos de la cámara que esté abierta. Forma corta: `lynkeus scan`.

| Argumento | Qué es |
|---|---|
| `value` | Lo que contiene el código. |

| Opción | Qué hace |
|---|---|
| `--type <qr\|ean13\|…>` | El tipo de código. Por defecto `qr`. |

### `lynkeus os gallery`

```bash
lynkeus os gallery [uri] [--cancel] [--name <name>] [--mime <type>]
```

En el host sin pantalla y en Lynkeus FastSim. Define qué responde el próximo selector de imágenes (`launchImageLibrary` y `launchCamera` de react-native-image-picker). Cada llamada deja lista una respuesta para una sola selección; si no queda ninguna, la app recibe una cancelación. En FastSim, si le pasas la ruta de un archivo de tu máquina, la app recibe su URI `file://`. Forma corta: `lynkeus gallery`.

| Argumento | Qué es |
|---|---|
| `uri` | Opcional. El archivo que devuelve el selector. |

| Opción | Qué hace |
|---|---|
| `--cancel` | El usuario canceló. |
| `--name <name>` | El nombre de archivo que se informa. |
| `--mime <type>` | El tipo MIME que se informa. |

### `lynkeus mock`

```bash
lynkeus mock [route] [--status <code>] [--body <json>] [--delay <ms>] [--times <n>] [--sticky] [--lost] [--patch <json>] [--remove <paths>] [--hold] [--release] [--socket <url part>] [--message <text>] [--drop] [--clear] [--list]
```

Responde una petición antes de que llegue a la red. Con esto, un estado de error, una espera larga o una lista vacía se consiguen con una línea, sin preparar nada en el backend.

En el host sin pantalla, el host hace de red y responde. En un simulador, un emulador o un teléfono lo responde el agente dentro de la app, antes de que la petición salga. Las reglas son las mismas en los dos lados, con una excepción: en un dispositivo `--sticky` no existe (la regla no sobrevive a un reinicio de la app).

La ruta se compara por contenido: `/api/orders` coincide con cualquier ruta que lo contenga, consulta incluida. Un `*` ocupa el lugar de un tramo de la ruta, o de parte de uno, y `**` el de varios. Si empieza con `^`, se lee como una expresión regular. Escribe solo la ruta: una URL completa se rechaza.

| Argumento | Qué es |
|---|---|
| `route` | Opcional. `'GET /path'`. Una ruta sin método coincide con cualquier método. Si empieza con `^` es una expresión regular; una que termina en `$` sin `^` adelante se rechaza. |

| Opción | Qué hace |
|---|---|
| `--status <code>` | El estado HTTP de la respuesta. Por defecto `200`. |
| `--body <json>` | El cuerpo, en JSON. |
| `--delay <ms>` | Responde después de ese tiempo. |
| `--times <n>` | Aplica la regla solo esa cantidad de veces, que va de 1 para arriba. Con `0` el comando termina con código `2`: si no quieres límite, no pases la opción. |
| `--sticky` | Conserva la regla cuando la app se reinicia con `reset`. Sin esta opción, `reset` la borra. |
| `--lost` | Pierde la respuesta, no la petición: la petición sale y el servidor la recibe y actúa, y a la app le llega un fallo de red. Así se prueba lo que pasa cuando la app cree que algo falló y en el servidor ya ocurrió. No se combina con `--status`, `--body` ni `--delay`: una petición perdida no tiene respuesta que moldear, y el comando termina con código `2` y lo dice. |
| `--patch <json>` | La petición llega al servidor y, antes de que la app lea la respuesta, ese objeto JSON se combina con el cuerpo que respondió: los objetos clave por clave, y cualquier otro valor reemplaza al que había. Para tocar una lista sin copiarla entera, pon en su lugar `{"$add":[…]}`, que le suma elementos, o `{"$remove":[…]}`, que se los quita. El estado y los encabezados no cambian. Lo aplica el agente dentro de la app en cualquier destino (pide `lynkeus-agent` 0.7.7 o posterior), y la petición que cambió queda marcada `patched`. Termina con código `2` si va junto a `--status`, `--body`, `--delay`, `--lost`, `--hold` o `--release`, o si el valor no es un objeto JSON. `--clear` también borra los patch y `--list` los muestra. |
| `--remove <rutas>` | Con o sin `--patch`: la petición llega al servidor y se quitan de su JSON las claves nombradas, como rutas con puntos separadas por comas o en una lista JSON (`user,data.items.0`). Un `null` en `--patch` deja el valor en `null`, no lo quita. Pide un agente que lo conozca; uno anterior hace fallar el comando. |
| `--hold` | Retiene las peticiones que coinciden con la ruta (obligatoria) hasta que las sueltes con `--release`. No tiene respuesta que moldear: con `--status`, `--body`, `--delay` o `--lost` el comando termina con código `2`. Con `--times n` retiene solo las primeras `n`. Con `--sticky`, el filtro sobrevive a un `reset` de la app en el host sin pantalla. |
| `--release` | Deja seguir a las peticiones retenidas: todas, o las que coinciden con la ruta. Siguen hacia una regla o hacia la red, de la más antigua a la más nueva. El filtro se mantiene, así que la próxima petición que coincida se retiene de nuevo. |
| `--socket <parte de la URL>` | En lugar de una ruta: actúa sobre los mensajes que llegan por un WebSocket cuya URL contiene este texto (con `^` al principio, una expresión regular). Va con `--drop`, `--hold`, `--release`, o `--patch` y `--remove`. |
| `--message <texto>` | Con `--socket`: solo los mensajes que contienen este texto, tal como lo mandó el servidor (con `^` al principio, una expresión regular). |
| `--drop` | Con `--socket`: la app nunca recibe esos mensajes. |
| `--clear` | Borra todas las reglas y filtros, y deja seguir a lo que estuviera retenido. |
| `--list` | Muestra las reglas y los filtros vigentes, y qué hay retenido y desde hace cuánto. |

```bash
lynkeus mock 'GET /api/orders' --status 500 --delay 3000
lynkeus mock '/api/orders' --body '[]' --times 1
lynkeus mock 'POST /api/orders' --lost --times 1   # el servidor crea el pedido; la app no se entera
lynkeus mock 'GET /api/orders' --hold              # la pantalla muestra su estado de carga y lo conserva
lynkeus mock --release                           # la petición sigue y llega la lista
lynkeus mock --list
```

**Retener.** `--hold` es un filtro que va antes de todo lo demás: una petición que coincide espera antes de que la vea una regla o la red, y para la app es una petición que todavía no respondió. Sirve para mirar un estado de carga todo el tiempo que haga falta, o para que dos peticiones lleguen en el orden que elijas. Al soltarla, responde la regla o la red, como habría respondido antes. En el host sin pantalla un `reset` de la app, y en todos `--clear`, sueltan lo que siga retenido (Lynkeus FastSim conserva reglas y filtros tras un `reset`, porque cada caso tiene su propio host), así que nada queda esperando, y una petición que la app canceló mientras tanto no se envía al soltarla.

Una petición retenida no se espera: `lynkeus idle`, el `--settle` de una captura y [`lynkeus clock --settle`](#lynkeus-os-clock) siguen sin ella, porque retenerla sirve para mirar el estado de carga. `lynkeus requests` y `clock --settle` la informan aparte, como `held`, y no la cuentan en `inFlight`. Funciona en el host sin pantalla, en un dispositivo o simulador a través del agente y en Lynkeus FastSim.

Una petición que contestó una regla (o cuya respuesta se perdió) queda marcada como `mocked` en el registro de peticiones y en la traza de la app, y [`lynkeus requests`](#lynkeus-requests) y [`lynkeus trace`](#lynkeus-trace) la muestran con `(mocked)`. Cuando un caso falla, la evidencia también la marca, y las razones del fallo no le echan la culpa al backend por una respuesta que armó el propio caso.

### `lynkeus os permissions`

```bash
lynkeus os permissions <action> <service>
```

Simulador de iOS y emulador de Android. Concede, revoca o restablece un permiso de la app. En Android solo existen `grant` y `revoke`, y el permiso se nombra como en Android: `CAMERA` o `android.permission.CAMERA`.

| Argumento | Qué es |
|---|---|
| `action` | `grant`, `revoke` o `reset`. |
| `service` | En iOS: `camera`, `photos`, `photos-add`, `location`, `location-always`, `microphone`, `contacts`, `contacts-limited`, `calendar`, `reminders`, `media-library`, `motion`, `siri` o `all`. En Android: el nombre de un permiso. |

### `lynkeus os push`

```bash
lynkeus os push <payload>
```

Solo en el simulador de iOS. Entrega una notificación push a la app. Si le das la notificación suelta, como `{"alert":"…"}`, Lynkeus la envuelve en `aps`.

| Argumento | Qué es |
|---|---|
| `payload` | Un JSON como `'{"alert":"…"}'`, o la ruta a un archivo `.json`. |

### `lynkeus os appearance`

```bash
lynkeus os appearance <mode>
```

Solo simulador. Cambia entre modo claro y oscuro.

| Argumento | Qué es |
|---|---|
| `mode` | `light` o `dark`. |

### `lynkeus os location`

```bash
lynkeus os location <where>
```

Solo simulador. Define dónde está el dispositivo.

| Argumento | Qué es |
|---|---|
| `where` | `<lat>,<lon>`, o `clear` para quitar la ubicación simulada. |

### `lynkeus os language`

```bash
lynkeus os language [tag] [--app <bundleId>]
```

Simulador y Android. Actúa sobre el dispositivo al que está conectada la app. En un simulador de iOS vuelve a abrir la app en otro idioma, y cada vez que Lynkeus vuelve a abrir esa app en ese simulador (`app.relaunch`, el reinicio antes de un caso, traerla de nuevo al frente) le pasa los mismos argumentos de arranque, que guarda en `~/.cache/lynkeus/launch-args/`; en un emulador o teléfono Android fija el idioma propio de la app con `cmd locale set-app-locales`, que pide Android 13 (API 33) o posterior y, por debajo, falla diciéndolo; en los dos casos la app se cierra y se vuelve a abrir. Un host (headless, FastSim) no tiene idioma que cambiar: si ya corre en el pedido, el paso pasa; si no, queda como no soportado ahí (fíjalo con `launch.locale`). Ojo: cambia el idioma del sistema para la app, no el que la app eligió. Si la app guarda su propio idioma (un selector dentro de la app que lo deja en su almacenamiento), lee ese primero y lo conserva entre reinicios. En ese caso hay que restablecerlo también en la app, con su comando de reset o borrando su almacenamiento.

| Argumento | Qué es |
|---|---|
| `tag` | Opcional. `de-DE`, `en-US`, … Si lo omites, se usa el idioma declarado en `lynkeus.config.json`. |

| Flag | Qué es |
|---|---|
| `--app <bundleId>` | La app que se reinicia. Si lo omites, la de `lynkeus.config.json`. Por MCP es el argumento `app` de `os_language`. |
| `--device <udid\|name\|serial>` | El simulador, o el emulador o teléfono (serie de adb), sobre el que actuar cuando hay más de uno. Si lo omites, el dispositivo al que está conectada la app. Por MCP es el argumento `device`; los demás comandos `os` que actúan sobre un simulador o emulador también lo aceptan. |

## Mapa (`map`)

El mapa es lo que Lynkeus sabe de la app antes de tocarla. Tiene dos fuentes: el código fuente, que se lee con `map build`, y los recorridos reales, que dejan `crawl`, los casos, los flows y cada `press` de una sesión o de un cliente MCP. Ninguno de estos comandos necesita la app corriendo, salvo que se indique.

### `lynkeus map build`

```bash
lynkeus map build [--as-base]
```

Lee el código fuente una vez y escribe en `.lynkeus/graph.json` las rutas, los `testID` y las navegaciones que encuentra. También sigue `popTo`, `jumpTo`, `dismissTo` y los métodos que la app le agrega a su objeto de navegación (`navigation.resetTo('Home')`).

Casi nunca hace falta llamarlo. Los comandos que usan el grafo lo construyen si no existe, y lo vuelven a construir si cambió o desapareció alguno de los archivos de los que salió, o si apareció un archivo nuevo en una de sus carpetas (en Expo Router, una pantalla nueva es solo eso). Para decidirlo comparan fechas de archivos, nada más. Sirve llamarlo a mano para ver qué se leyó y qué no, o para guardar una base con `--as-base`.

| Opción | Qué hace |
|---|---|
| `--as-base` | Guarda además una copia como `graph.base.json`, contra la que compara `map check`. |

### `lynkeus map screens`

Lista todas las rutas del grafo y todas las que alguna ejecución abrió de verdad. No tiene argumentos ni opciones.

### `lynkeus map show`

```bash
lynkeus map show <route>...
```

Muestra los `testID` y las navegaciones que una pantalla probablemente tiene, según el código fuente. También dice cuántas veces se leyó la pantalla con la app corriendo o, si nunca se leyó, qué casos pasaron por ella en su última ejecución aprobada. Una pantalla por la que pasó `crawl` cuenta como leída, con los `testID` que encontró ahí.

Además cita del código dos cosas: qué espera cada control (su `disabled` y las condiciones para que aparezca) y qué llamadas abren la pantalla, con archivo, línea y condiciones. La lista `where:` aclara qué es cada nombre que aparece en ellas; si se define en otro archivo, queda solo el nombre.

| Argumento | Qué es |
|---|---|
| `route` | Una pantalla o varias a la vez, por ejemplo `Settings.Main Settings.Security`. |

### `lynkeus map paths`

```bash
lynkeus map paths <route>
```

Muestra qué lleva a una ruta: primero lo observado en recorridos reales, después lo deducido del código. Lo observado sale de `crawl` y de cualquier toque que haya llevado a otra ruta, o abierto o cerrado una hoja, durante un caso, un flow, una sesión o una conversación por MCP.

| Argumento | Qué es |
|---|---|
| `route` | Por ejemplo `Checkout.Confirm`. |

### `lynkeus map plan`

```bash
lynkeus map plan [--from <Route>] [--to <Route>]
```

Da indicaciones para ir de una ruta a otra: qué botón pulsar en cada pantalla. Forma corta: `lynkeus plan`.

Los toques salen del grafo de rutas y de lo que vieron las corridas y `crawl` (`.lynkeus/edges.jsonl`). Nunca usa un botón de volver o de cerrar (`header-back-button`, `Go back`), porque lleva a donde sea que la app estaba antes. Tampoco usa un control que alguna vez llevó desde una misma pantalla a pantallas distintas.

| Opción | Qué hace |
|---|---|
| `--from <Route>` | La ruta de partida. |
| `--to <Route>` | La ruta de destino. |

### `lynkeus map impact`

```bash
lynkeus map impact <file>… [--depth <n>] [--direct]
```

Lista las pantallas a las que puede llegar un cambio en el código, de la más cercana a la más lejana.

| Argumento | Qué es |
|---|---|
| `file` | Uno o más archivos fuente modificados. |

| Opción | Qué hace |
|---|---|
| `--depth <n>` | A cuántas importaciones de distancia se busca. Por defecto `4`. |
| `--direct` | Solo la pantalla y quienes la importan directamente. |

### `lynkeus map ci`

```bash
lynkeus map ci [--force] [--depth <n>] [--cases]
```

Escribe un workflow de GitHub que comenta en cada pull request qué pantallas alcanza su diff.

El archivo queda en `.github/workflows/lynkeus-map-check.yml`. En cada pull request construye el mapa desde el código (sin app ni dispositivo), ejecuta `map check` contra la rama base y mantiene un único comentario actualizado.

| Opción | Qué hace |
|---|---|
| `--force` | Sobrescribe el workflow si ya existe. |
| `--depth <n>` | A cuántas importaciones de distancia busca la comprobación. Por defecto `4`. |
| `--cases` | Suma un job que corre los casos que alcanza el pull request (`lynkeus ci --affected`) en los destinos headless y FastSim de `cases.targets`. Necesita un backend (`ci.backend`) y estos secretos en el repositorio: `LYNKEUS_TOKEN`, `LYNKEUS_CLOUD_KEY` si usa FastSim y `LYNKEUS_REPORTS_KEY` si el CI sube sus ejecuciones. Más en [Ejecutar en CI](/es/guides/ci/#saber-qué-pantallas-toca-un-pull-request). |

### `lynkeus map check`

```bash
lynkeus map check [--base <ref>] [--graph-base <file>] [--depth <n>]
```

Describe una rama desde el punto de vista de la app: qué pantallas alcanza su diff y qué rutas, navegaciones o `testID` cambiaron.

| Opción | Qué hace |
|---|---|
| `--base <ref>` | La referencia de git contra la que se compara. Por defecto `main`. |
| `--graph-base <file>` | El grafo contra el que se compara. Por defecto `.lynkeus/graph.base.json`. |
| `--depth <n>` | A cuántas importaciones de distancia se busca. Por defecto `4`. |

### `lynkeus map changes`

```bash
lynkeus map changes [--last <n>]
```

Lista los `testID` que aparecieron, desaparecieron o se movieron en una pantalla grabada desde la última vez que se leyó. Solo tiene datos si antes grabaste pantallas con `lynkeus screen --record` o con `LYNKEUS_RECORD_SCREENS=1`.

| Opción | Qué hace |
|---|---|
| `--last <n>` | Cuántos cambios mostrar. Por defecto `30`. |

## Ejecuciones

Este grupo reúne todo lo que recorre la app de principio a fin: flows, casos, recorridos automáticos, grabaciones y los reportes que dejan.

Un **flow** es un archivo JSON con un nombre, las variables que necesita y una lista de pasos. Un **caso** es un archivo Markdown con `setup`, `steps` y `expected`; su formato está en [Formato de un caso](/es/reference/case-format/).

### `lynkeus run`

```bash
lynkeus run <flow.json> [--var <k=v>] [--screenshots] [--diff] [--events]
```

Reproduce un flow con sus variables. Informa por cada paso la duración, la ruta y los errores.

| Argumento | Qué es |
|---|---|
| `flow.json` | El archivo del flow. |

| Opción | Qué hace |
|---|---|
| `--var <k=v>` | Una variable del flow. Se puede repetir. |
| `--screenshots` | Toma una captura de pantalla por paso. |
| `--diff` | Imprime qué cambió en pantalla después de cada paso. |
| `--events` | Guarda los eventos de analítica de la app por paso, en `runs/…/events.jsonl`. Vacía el búfer de eventos de la app. |

```bash
lynkeus run flows/login.json --var phone=1155550123 --diff --screenshots
```

### `lynkeus events`

```bash
lynkeus events [--run <dir>] [--name <regex>]
```

Muestra lo que la app envió a su analítica. Sin `--run`, lo que lleva registrado hasta ahora, sin vaciarlo. Con `--run`, los eventos que guardó un `run --events`, cada uno con el paso y la ruta en que ocurrió.

| Opción | Qué hace |
|---|---|
| `--run <dir>` | La carpeta de una ejecución, o `last` para la más reciente. |
| `--name <regex>` | Solo los eventos cuyo nombre coincide. |

### `lynkeus events diff`

```bash
lynkeus events diff <before> <after>
```

Compara el mismo flow en dos builds: qué eventos aparecieron, desaparecieron o cambiaron de forma.

| Argumento | Qué es |
|---|---|
| `before` | La carpeta de la ejecución de referencia (la de `main`). |
| `after` | La carpeta de la ejecución de la rama, o `last`. |

### `lynkeus funnel check`

```bash
lynkeus funnel check <name> [--run <dir>]
```

Comprueba que una ejecución produjo un embudo: cada evento, en orden y con las propiedades que necesita. Termina con código `1` si falta un paso, está fuera de orden o tiene la forma equivocada.

Un embudo se declara en `.lynkeus/funnels/<name>.json`:

```json title=".lynkeus/funnels/signup.json"
{
  "steps": [
    { "event": "signup_started", "props": { "source": "string", "step": "number" } },
    { "event": "signup_completed" }
  ]
}
```

En `props`, cada propiedad nombra el tipo que necesita el tablero de analítica, o un valor concreto por el que filtra.

| Argumento | Qué es |
|---|---|
| `name` | El nombre del embudo. |

| Opción | Qué hace |
|---|---|
| `--run <dir>` | La carpeta de una ejecución, o `last`. Por defecto `last`. |

### `lynkeus funnel report`

```bash
lynkeus funnel report [--last <n>]
```

Recorre las ejecuciones guardadas y dice qué pasos de cada embudo produce alguna, y cuáles no produce ninguna.

| Opción | Qué hace |
|---|---|
| `--last <n>` | Cuántas ejecuciones recientes revisar. Por defecto `50`. |

### `lynkeus flake`

```bash
lynkeus flake <flow.json> [--times <n>] [--var <k=v>]
```

Ejecuta el mismo flow varias veces y dice cuántas pasó, y en qué paso y con qué error falló las demás. Convierte un test intermitente en un número y un paso.

| Argumento | Qué es |
|---|---|
| `flow.json` | El archivo del flow. |

| Opción | Qué hace |
|---|---|
| `--times <n>` | Cuántas ejecuciones. Por defecto `5`. |
| `--var <k=v>` | Una variable del flow. Se puede repetir. |

### `lynkeus smoke`

```bash
lynkeus smoke [Route.Prefix]… [--params <file>] [--screenshots] [--read-only] [--overlay-when <target>] [--overlay-flow <flow.json>]
```

Abre todas las rutas de las que no consta que exijan parámetros, o solo las que empiezan con los prefijos dados, y registra qué se renderiza en cada una. Cuáles los exigen se lee de los tipos `…ParamList` de la app (`--params`, si no `app/navigation/types.d.ts`, y si no, de donde el código los declare): se abre una ruta tipada `undefined` o con todas las claves opcionales, y también una cuyos parámetros no se pueden leer. Tampoco se abre, diga lo que diga su tipo, una ruta cuya pantalla lee `route.params` sin valor por defecto (`route.params.id`, `const { id } = route.params`, `'id' in route.params`), porque fallaría; `route.params?.id` o `route.params ?? {}` no cuentan. Salta con `app.nav`, así que inicia sesión antes para las pantallas que la piden. A una pantalla que vive dentro de un tab o un stack todavía cerrado se llega por el navegador que la contiene (`navigate('Main', { screen: 'Wallet' })`), que smoke saca del anidamiento del grafo de rutas. Si el navegador se arma con un solo objeto y la pantalla está en el stack de una pestaña, también pasa por esa pestaña (`navigate('Shop.Tabs', { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } })`), porque el grafo guarda en qué pestaña está. Si el grafo no sabe dónde va, la prueba bajo cada ruta que es un navegador, una tras otra. Cuando el navegador declara la pantalla solo bajo una condición (`{isTester && <Stack.Screen …>}`) que no se cumple para el usuario de la sesión, smoke lo informa con esa condición y su línea, en lugar de decir que ningún navegador la tiene. Si ninguna navegación la abre, como pasa con una pestaña de una barra que no está abierta y que la app solo muestra al tocar su pestaña, smoke repite lo que hicieron las corridas anteriores: va a la pantalla donde se vio un toque que llevaba ahí (`.lynkeus/edges.jsonl`) y lo toca. Prueba hasta tres toques, empezando por el que más veces se vio. Cuando una pantalla pide un permiso o aparece una alerta del sistema (la de la cámara, por ejemplo), queda como problema de esa ruta con lo que pide, del estilo "it asks for camera permission". Smoke la cierra antes de pasar a la siguiente: toca el botón de rechazar si la alerta trae sus textos (los reconoce en inglés, español, portugués, francés, alemán e italiano, según el idioma del dispositivo) y, si no, relanza la app. Nunca deja una abierta al terminar, porque el caso que corra después encontraría la app inactiva. Si no logra cerrarla, la corrida termina en esa ruta: las que siguen solo relanzarían la app y fallarían detrás de la alerta. La respuesta te dice que la contestes en el dispositivo o que des el permiso antes de correr con `os permissions grant <servicio>` (un simulador conserva la alerta que ya estaba en pantalla aunque después se dé el permiso). Si una ruta abre una vista que ocupa toda la ventana y la deja ahí (un escáner, una hoja que la app monta por encima de la navegación), esa vista taparía todas las rutas siguientes. Por eso, cuando los controles de esa vista siguen en la pantalla de la ruta siguiente, smoke reinicia la app y vuelve a abrir la ruta, y así la captura y los problemas son de esa pantalla. Si la vista sigue ahí después de reiniciar, es parte de la app y smoke no reinicia más por ella. Una pantalla con todos sus controles tapados por una vista que ocupa toda la ventana tiene eso como problema: `every control on it is covered: a touch reaches #scanner-back, "Scan a code" instead, a view in front of the screen`. Las rutas que son navegadores (su archivo declara otras rutas, como una barra de pestañas) no se abren, porque navegar a ellas falla; se abren sus pantallas, y la respuesta lista los navegadores que dejó afuera. Si nombras uno completo, se abre igual. Si la app se cae al abrir una ruta (`App disconnected mid-call`), esa ruta pasa a la lista de las que necesitan parámetros como "crashed when opened without params", y smoke vuelve a abrir la app y sigue con las demás. Si una ruta lanza un error al renderizar, queda una caja roja y la app se queda sin navegación, cosa que descubre la ruta siguiente. Cuando la app registró un TypeError, que es lo que lanza una pantalla abierta sin los parámetros que lee, smoke no la da por fallida: la suma a las que necesitan parámetros y la nombra junto al error. Cualquier otro error queda como problema de esa ruta. Las rutas que lanzaron un error o tiraron la app de esta forma no se vuelven a abrir en las próximas ejecuciones de smoke, que explican el motivo, hasta que las nombres exactamente (`lynkeus smoke Orders.Detail`). También cuenta como que exige parámetros un tipo que es una unión de objetos con alguna clave obligatoria en cada uno. Después reinicia la app sin borrar sus datos (la sesión sigue iniciada). En un simulador, un emulador o un teléfono la cierra y la abre con su identificador (`--app`, `app` en `lynkeus.config.json` o el que mandó el agente); en FastSim y en el host headless se lo pide al host y no hace falta identificador: FastSim vuelve a ejecutar el JavaScript de la app en el mismo proceso y el host headless la monta de nuevo. Si la app se cae y se lleva la conexión, ya no queda a quién pedírselo: cuando el host de FastSim lo arrancó `fastsim start`, smoke lo vuelve a arrancar con el mismo bundle, y la ruta salteada muestra el error de JavaScript que dejó el log del host. `crawl` también muestra ese error cuando la app se cae mientras explora. Luego corre las `cases.interruptions` que estén en pantalla y `crawl.login`, igual que crawl, vuelve a la ruta donde empezó y abre de nuevo la siguiente. Lo hace hasta cinco veces por ejecución. Corta antes, con el motivo y la cantidad de rutas que quedaron sin probar (`summary.json` las lista), si tras el reinicio la app vuelve sin navegación (puede estar restaurando la ruta que la rompió) o si tres rutas seguidas fallan con el mismo error. Con `"logbox": "dismiss"`, el LogBox queda cerrado todo el tiempo y cada error que cerró se anota como problema de la ruta abierta. Cada pantalla queda en `.lynkeus/runs/smoke/<hora>`, con `summary.json`. Por MCP es la herramienta `smoke`, que responde cuántas pantallas están bien, cuáles tienen problemas y dónde quedaron los archivos. Conviene cuando la pregunta es si cada pantalla abre: una ejecución las revisa todas, en vez de escribir un caso por pantalla. No escribe casos, así que `case coverage` no cuenta las pantallas que abrió.

| Argumento | Qué es |
|---|---|
| `Route.Prefix` | Opcional, repetible. Solo las rutas bajo estos prefijos. |

| Opción | Qué hace |
|---|---|
| `--params <file>` | El mapa de tipos de los parámetros de ruta, relativo a la carpeta de la app. |
| `--screenshots` | Toma una captura de pantalla por pantalla. |
| `--read-only` | Contesta con un 403 cada POST, PUT, PATCH y DELETE antes de que salga de la app, con las mismas reglas que `lynkeus mock`. Cada pantalla que smoke abre hace sus propias peticiones, como si la abriera una persona, y eso incluye escrituras: una pantalla que crea algo al abrirse lo crea para el usuario con la sesión iniciada. Sin esta opción, la respuesta cuenta cuántas escrituras salieron. Las reglas se borran al terminar y se vuelven a poner tras cada reinicio, después de que `crawl.login` inicia sesión. |
| `--overlay-when <target>` | Un objetivo que la app muestra por su cuenta: una pantalla de bloqueo, un pedido de calificación. |
| `--overlay-flow <flow.json>` | El flow que lo quita de en medio. |

### `lynkeus crawl`

```bash
lynkeus crawl [Route] [--depth <n>] [--max <n>] [--to <Route>] [--fresh] [--overlay-when <target>] [--overlay-flow <flow.json>] [--login-flow <a.json,b.json>] [--var <k=v>] [--var-cmd <name='cmd'>] [--read-only] [--press-anything] [--toggles] [--verbose]
```

Pulsa todos los controles que encuentra y aprende adónde lleva cada uno. Lo que aprende alimenta a `map paths` y `map plan`.

Termina una pantalla antes de pasar a otra, y anota en `.lynkeus/frontier.jsonl` lo que no llegó a pulsar, así que una segunda ejecución continúa en lugar de repetir.

Por MCP es una de las herramientas que se sirven por defecto, y cada llamada es corta: un nivel y 12 toques, salvo que pida otra cosa con `depth` o `max`. La respuesta es un resumen (pantallas encontradas, caminos nuevos, problemas, toques que escribieron y por eso no siguió, y toques que sacaron a la app con lo que abrieron), no una línea por toque.

Un toque que cierra la sesión (un botón Log Out) deja el camino de vuelta detrás del inicio de sesión: la raíz de la app pasa a tener solo las pantallas de entrada, y la pantalla de la que venía el recorrido ya no está montada. Si en `lynkeus.config.json` declaras `crawl.login`, una macro de `cases.macros` que inicia sesión (por ejemplo `app.signIn`), el recorrido la ejecuta en ese punto, vuelve y sigue. También la ejecuta al empezar si arranca en la pantalla que esa macro espera. Una pantalla que solo existe sin sesión (el propio Login) se recorre una vez y después se deja, porque `crawl` nunca cierra la sesión para volver a ella. Sin `crawl.login`, el recorrido se detiene en el inicio de sesión y el resumen lo dice, con la clave que hay que declarar.

Hay pantallas que necesitan parámetros de ruta: su código lee `route.params` sin un valor por defecto, y `smoke` las detecta. El recorrido nunca las abre por nombre, ni siquiera para volver a ellas, porque sin esos parámetros la app se cae (`Cannot read property 'amount' of undefined`). A esas pantallas solo llega pulsando el control que lleva ahí. Cuando tendría que abrirla por nombre (para empezar, retomar o volver), la deja y lo dice: `PaySummary is not opened by name: it needs params (amount); only a press leads there`.

No toda pantalla que no abre por su nombre está detrás de un inicio de sesión. Una que vive en un navegador cerrado en ese momento, como una pestaña de otra barra, tampoco se puede abrir por nombre. Si pasa eso y la pantalla donde empezó el recorrido sigue abriendo, la sesión no se cerró: el recorrido deja esa pantalla y sigue con las demás. El resumen las lista y sugiere correr `crawl --from` desde una de ellas para terminar lo que queda detrás.

Cada vez que relanza la app (para cerrar un navegador dentro de la app, o porque la app no volvió al frente), el recorrido ejecuta primero las `cases.interruptions` cuyo `see` está en pantalla, y después `crawl.login` si está a la vista la pantalla o el control con el que empieza. Así, una app que al abrirse muestra una pantalla de bloqueo o pide un código vuelve a quedar usable, en lugar de parecer un toque que cerró la sesión. Si aun así el recorrido se detiene en un inicio de sesión después de relanzar, el resumen avisa que la causa puede ser una pantalla así y nombra las dos claves.

El recorrido se queda con la app en la que empezó: si otra app llama al mismo puerto (el build de desarrollo de un segundo dispositivo), se la rechaza hasta que termina, aunque la app recorrida esté detrás del navegador o se esté reiniciando. En una sesión interactiva, un toque del que no se sabe con certeza adónde llevó no se registra, así que no queda ningún camino entre dos apps distintas.

Hay toques que mandan la app al fondo: un enlace que se abre en el navegador, un botón que abre otra app. Para `crawl` eso es una salida de la app. Anota qué se abrió, no vuelve a tocar ese control y trae la app de nuevo al frente como Lynkeus la lanza (`simctl launch` en el simulador, el intent del launcher en Android), así que la app conserva su estado. Solo si no vuelve, la relanza. Para eso necesita el bundle id o el application id de la app: `app` en `lynkeus.config.json` o `--app`.

Otros toques no mandan la app al fondo, pero le ponen encima algo que ella no dibuja: un navegador integrado (`SFSafariViewController` en iOS, una Custom Tab en Android) o la pantalla propia de un SDK nativo. Lynkeus no puede leer esa vista ni tocar a través de ella, así que `crawl` también lo cuenta como salida de la app. Anota el toque, no lo repite, reinicia la app para quitar la vista (su botón de cerrar queda fuera del alcance de la app) y vuelve caminando a la pantalla donde estaba. Si la vista aparece cuando el toque ya había respondido, el siguiente control falla debajo de ella y la culpa se la lleva el toque anterior, que es el que la abrió.

Los interruptores, las casillas y los demás toggles quedan sin tocar por defecto. No escriben en el backend como un formulario, pero lo que cambian (un interruptor de "ocultar saldo", una preferencia de notificaciones) puede quedar guardado en el dispositivo y hacer fallar los casos que vengan después. El recorrido reconoce un toggle por su rol (`switch`, `checkbox`, `radio`, `togglebutton`), por tener estado marcado o desmarcado, porque la fila que pulsaría contiene un switch nativo, porque el componente que lo envuelve se llama como uno (un `Checkbox`, `ThemeToggle` o `RadioButton` propio de la app; lo detecta `lynkeus-agent` desde 0.7.7), o porque su testID o su etiqueta lo dicen con una palabra suelta (`toggle-debug-button`, `notifications-switch`). El resumen enumera los que dejó sin tocar. Con `--toggles`, o `crawl.toggles: true` en `lynkeus.config.json`, también los pulsa, y a cada uno lo vuelve a pulsar enseguida para dejar el ajuste como estaba; si no logra deshacerlo, lo anota como problema.

También hay botones comunes que funcionan como un toggle sin declararlo, por ejemplo el ícono del ojo que oculta el saldo. Si después de un toque la app sigue en la misma pantalla, con los mismos controles, y solo cambiaron textos o valores en cualquier parte de ella (muchas veces en otro elemento, como un saldo que queda vacío u oculto), el recorrido vuelve a pulsar el botón para dejarlo como estaba. El resumen enumera esos toques junto con lo que cambió (`#privacy-balance: "$120" → nothing`) y avisa si después del segundo toque la pantalla no quedó igual que antes. Si el toque además escribió en el backend, no lo repite, porque volvería a escribir; el resumen pide deshacerlo en el dispositivo. Para que el recorrido no lo toque nunca, agrégalo a `crawl.never`.

Los toques sobre una pantalla que maneja `cases.interruptions` (el teclado de una pantalla de bloqueo, por ejemplo) no se aprenden como caminos, como tampoco los pasos `do` de la propia interrupción. Así `case new` no arma un camino que pase por un código de acceso. Y si una macro del proyecto arranca en la pantalla donde empieza el caso (su primer paso espera esa pantalla), `case new` empieza por esa macro.

En un build de desarrollo puede saltar el LogBox de React Native después de un toque, por un error de render, una excepción no capturada o un `console.error`. El recorrido lo anota como problema de ese toque, con el error que muestra el LogBox, lo cierra desde dentro de la app y sigue. Con `"logbox": "dismiss"` en `lynkeus.config.json` el LogBox no llega a verse en todo el recorrido, y cada error que habría mostrado queda igual en la lista, junto al toque que lo provocó.

:::caution
Por defecto, el recorrido es de solo lectura. En cuanto una pulsación hace que la app escriba (un `POST`, `PUT`, `PATCH` o `DELETE`), `crawl` lo informa, deja de explorar más allá y no vuelve a pulsar ese control. Aun así, esa primera pulsación sí ocurre. Los controles que no deben pulsarse nunca van en `crawl.never`, en [`lynkeus.config.json`](/es/reference/configuration/). Lynkeus no trae ninguna lista propia, porque cuáles controles son irreversibles depende de cada app.
:::

| Argumento | Qué es |
|---|---|
| `Route` | Opcional. Dónde empezar. Por defecto, la pantalla actual. |

| Opción | Qué hace |
|---|---|
| `--depth <n>` | Cuántas pantallas de profundidad. Por defecto `1`. |
| `--max <n>` | Cantidad máxima de pulsaciones. Por defecto `80`. |
| `--to <Route>` | Camina hacia esa ruta y se detiene al llegar, en lugar de explorarlo todo. |
| `--fresh` | Ignora lo que ejecuciones anteriores ya pulsaron. |
| `--overlay-when <target>` | Un objetivo que la app muestra por su cuenta. |
| `--overlay-flow <flow.json>` | El flow que lo quita de en medio. |
| `--login-flow <a.json,b.json>` | Los flows que vuelven a iniciar sesión después de un reinicio, separados por comas. |
| `--var <k=v>` | Una variable de flow. Se puede repetir. |
| `--var-cmd <name='cmd'>` | Una variable que se obtiene ejecutando un comando de shell cuando hace falta. Se puede repetir. |
| `--read-only` | Responde con un 403 a cada `POST`, `PUT`, `PATCH` y `DELETE` antes de que salga de la app: ninguna pulsación cambia nada en el backend. `crawl.login` puede iniciar sesión igual. |
| `--press-anything` | Sigue explorando después de una pulsación que escribió. Solo para un entorno descartable. |
| `--toggles` | Pulsa también interruptores, casillas y demás toggles, y deshace cada cambio enseguida. Equivale a `crawl.toggles: true`. |
| `--verbose` | Imprime cada recuperación y cada decisión. |

### `lynkeus record`

```bash
lynkeus record [start|stop] [id] [--write] [--title <text>] [--out <flow.json>] [--so-far] [--screenshots]
```

Observa lo que una persona hace en la app. En una terminal, al pulsar Ctrl-C escribe un flow con cada paso y lo que causó.

Por MCP (la herramienta `record`) o en `lynkeus session`, `record start` empieza a observar y responde enseguida, y `record stop [id]` arma el borrador de un caso: un paso por toque sobre su `testID` o su texto (con `nth` si hay varios iguales), lo escrito en el campo con foco (si está enmascarado, queda por completar), un `app.wait` por cada pantalla a la que llevó y por cada escritura que mandó la app, el camino hasta donde empezó la grabación y algunos `app.see` de donde terminó. Un toque que desplazó una lista, o que no cayó sobre nada con `testID` o texto, queda como comentario. `--write` lo guarda en la carpeta de casos; córrelo con `case run` antes de confiar en él. Lo que hagan otras herramientas mientras tanto también queda grabado, y por eso sirve para convertir rápido en caso un recorrido que maneja un agente: `record start`, los toques y lo que escribe, y `record stop` arma el caso en una sola llamada, sin escribirlo paso a paso. Si otro proceso dibuja algo encima de la app (en iOS, el aviso para guardar la contraseña después de iniciar sesión escribiendo), la grabación hace lo mismo que una corrida de casos: si el aviso tiene un botón "Not Now", lo pulsa; si no tiene texto, relanza la app en el simulador, y el borrador incluye un bloque `on: ios` que relanza la app y espera la pantalla que había debajo. Si no logra pasar, `record stop` lo dice y explica qué puede hacer la persona. En headless y en Lynkeus FastSim `record start` se niega y lo dice.

Cada toque lleva el nombre del control al que realmente llegó: el agente le pregunta al lado nativo qué alcanza un toque en ese punto. Así, tocar una hoja inferior o un modal abierto registra el control de la hoja y nunca el de la pantalla que quedó debajo. Un toque cuenta como pulsación salvo que el dedo se haya movido más de 10 puntos; en ese caso fue un arrastre y queda en el borrador como comentario. Si mientras graba deslizas un objetivo con `swipe` o `app.swipe`, queda un paso `app.swipe` sobre ese objetivo, sin el arrastre que lo produjo. Si pulsaste algo en el segundo anterior a que respondiera `record start`, como el botón que abrió la pantalla, ese toque es el primer paso. El camino hasta donde empezó la grabación pasa solo por controles que un caso puede pulsar; una navegación sin un control visible que la dispare queda afuera. Con un agente anterior a 0.7.7 nada de esto se registra, y un toque en una lista que se movió bajo el dedo todavía se toma como desplazamiento.

Los toques solo se registran en builds de dispositivo montados con `auto()`; un host sin pantalla registra únicamente rutas y peticiones. Mientras graba, las líneas que escribas por la entrada estándar se ejecutan como comandos.

| Opción | Qué hace |
|---|---|
| `--out <flow.json>` | Dónde escribir el flow. |
| `--so-far` | Arma un borrador con la traza tal como está y termina. |
| `--screenshots` | Toma una captura de pantalla por toque. Quedan listadas en `<out>.strip.md`. |

### `lynkeus snapshot`

```bash
lynkeus snapshot <name> [--update] [--pixels] [--tolerance <ratio>] [--no-freeze]
```

Guarda una referencia de una pantalla y compara contra ella: su árbol y, en un simulador, sus píxeles.

El árbol es la pantalla como líneas anidadas de significado: tipos, etiquetas, `testID`, valores y estados, sin geometría. Un título renombrado o un botón que desapareció es una línea que cambia. Las referencias se guardan en `.lynkeus/snapshots/` y las diferencias en `.lynkeus/runs/`.

| Argumento | Qué es |
|---|---|
| `name` | El nombre de la referencia, por ejemplo `onboarding-hero`. |

| Opción | Qué hace |
|---|---|
| `--update` | El cambio es intencional: sobrescribe la referencia. |
| `--pixels` | Compara también una captura de pantalla. Solo simulador. |
| `--tolerance <ratio>` | Qué fracción de los píxeles puede diferir. Por defecto `0.001`. |
| `--no-freeze` | No fija la barra de estado antes de la captura. |

### `lynkeus case run`

```bash
lynkeus case run [files]… [opciones]
```

Ejecuta casos: prepara el backend con los fixtures, corre los pasos contra la app y, si uno falla, guarda la evidencia.

Sin archivos, ejecuta todos los casos de `cases.dir`. Un caso que falla se ejecuta una vez más antes de darse por fallido, salvo que uses `--once`. El comando termina con código `0` si ningún caso falló, `1` si alguno falló y `2` si las opciones no son coherentes entre sí.

| Argumento | Qué es |
|---|---|
| `files` | Opcional, repetible. Los archivos de los casos, sus `id`, o una carpeta (se toman todos los casos que hay bajo ella). Por defecto, todos los `.md` bajo `cases.dir`, salvo `README.md`, `FORMAT.md` y `CATALOG.md`. |

Opciones que deciden qué se ejecuta y cómo:

| Opción | Qué hace |
|---|---|
| `--on <destinos>` | Corre los casos a la vez en varios destinos. `targets` usa los que declaró el proyecto para cada caso (`cases.targets`, o el `targets:` del propio caso); si falta uno de ellos en esta máquina, la comprobación queda incompleta y el comando falla. `all` usa todos los que tiene la máquina, y uno que falte aparece con el motivo sin hacer fallar la ejecución. También se pueden nombrar, separados por comas: `headless`, `fastsim:ios`, `fastsim:android`, `ios` (la app en el simulador de iOS), `android` (la app en el emulador de Android o en un teléfono) y `fastsim` (el último bundle, de cualquier plataforma). Las apps de iOS y de Android comparten el puerto, cada una con su conexión, y corren por turnos: primero `ios`, después `android` (la ejecución lo avisa). Los destinos de host corren al mismo tiempo. `simulator` (o `emulator`, o `device`) es la app de dispositivo que esté conectada, de cualquier plataforma. Responde con una línea por caso y por destino; un caso que falla en cualquier destino que corrió hace fallar la ejecución. No se combina con `--host`, `--host-command`, `--keep-hosts` ni `--ports`. |
| `--bundle <dir>` | Con `--on` y un destino de FastSim: la carpeta que hizo `fastsim-bundle`. Por defecto, el último bundle de la plataforma de ese destino dentro de `.lynkeus`. |
| `--host` | Arranca `headless start` para la ejecución y lo detiene al terminar. Si el host muere en medio de un caso, o su app deja de contestar, se arranca otro antes del caso siguiente (ver [Si el host se cae](#si-el-host-se-cae)). |
| `--host-heap <percent>` | Con `--host` o `--keep-hosts`: antes de cada caso se le pregunta al host cuánta memoria usa, y si pasó de este porcentaje de su límite se arranca de nuevo. Por defecto `60`. |
| `--once` | No da una segunda oportunidad al caso que falla. |
| `--seed <text>` | Hace que `{{random.letters}}` y `{{random.digits}}` se repitan entre ejecuciones y se lo pasa a los hosts que la ejecución arranca. Por defecto `launch.seed`, y luego `LYNKEUS_SEED`. Ver [Datos de arranque](#datos-de-arranque). |
| `--locale <tag>` | La etiqueta de idioma con la que arranca el host que lanza la ejecución, por ejemplo `es-ES`. Por defecto `launch.locale`, y luego `LYNKEUS_LOCALE`. |
| `--time-zone <zone>` | La zona horaria IANA del host que lanza la ejecución, por ejemplo `Europe/Madrid`. Por defecto `launch.timeZone`, y luego `LYNKEUS_TIME_ZONE`. |
| `--epoch <iso>` | El instante en que empieza el reloj de la app en un host que lanza la ejecución, en ISO 8601 o en milisegundos desde 1970. Por defecto `launch.epoch`, y luego `LYNKEUS_EPOCH`. |
| `--continue` | Sigue ejecutando los pasos de un caso después de que uno falla. Si lo que falla es el `setup`, el caso se detiene igual. |
| `--dry-run` | Analiza los casos y lista sus pasos sin ejecutarlos. Detecta pasos mal escritos. |
| `--brief` | Con `--on`, muestra solo los casos que no pasaron (o que pasaron al reintentar), el conteo de cada destino y la primera línea de cada nota; si esa línea es larga, solo hasta los primeros dos puntos. Debajo de cada fallo va la primera línea de la pantalla donde quedó. Sirve para una suite en varios destinos, donde treinta líneas en verde no aportan nada. Con o sin `--brief`, una nota que varios destinos repiten palabra por palabra (el aviso de una biblioteca, por ejemplo) aparece una sola vez, con todos esos destinos. |
| `--verbose` | Muestra entero el caso que falla: el error completo, toda la pantalla y todas las peticiones. Sin esta opción, de la pantalla queda lo que nombraría una comprobación (las filas de una lista contadas, testIDs y controles primero), solo aparecen las peticiones que fallaron, quedaron sin respuesta o eran simuladas, y un aviso idéntico al de la ejecución anterior en el mismo proceso ocupa una línea. `cases.jsonl`, `--report` y `--json` guardan todo siempre. |
| `--prepared <dir>` | Dónde deja `case prepare` los `setup` hechos por adelantado. Un caso que encuentra el suyo allí se lo salta. |

Opciones que deciden qué queda guardado:

| Opción | Qué hace |
|---|---|
| `--out <dir>` | Escribe la ejecución como un directorio que un reporte puede leer: `run.json` y `cases.jsonl`, con una línea por intento. |
| `--screenshots` | Con `--out`: una captura de pantalla después de cada paso de la app. |
| `--settle <ms>` | Con `--screenshots`: cuánto tiempo tiene que estar quieta la pantalla antes de tomar la captura. Por defecto `150`; usa `700` para capturas que dos ejecuciones van a comparar. Por MCP, `case_run` acepta también `settle`, `still` y `frames`. |
| `--frames-on-change` | Con `--screenshots`: un paso que solo mira (`app.see`, `app.wait`) sobre una pantalla que no cambió comparte la última captura en lugar de tomar otra. En un simulador o emulador las capturas son lo más lento: una ejecución que les dedica buena parte del tiempo lo avisa, y una que repite casos que ya corrieron ahí sugiere headless o Lynkeus FastSim para iterar y dejar el dispositivo para la comprobación final. |
| `--keep-frames <dir>` | Con `--screenshots`: guarda ahí las capturas de cada caso aprobado, para compararlas con una falla posterior. |
| `--base-frames <dir>` | Con `--out`: agrega a la ejecución la captura guardada ahí del paso que falló. |
| `--still <ms>` | Con `--screenshots`, en un simulador o un emulador: repite cada captura hasta que dos seguidas coinciden, con esta separación en milisegundos. Sirve para una transición nativa que el agente no ve. |
| `--frames <avif\|png>` | Con `--screenshots`: el formato de las capturas. `avif` (por defecto) pesa cerca de un quinto de un PNG cuando lo escribe el host (Lynkeus FastSim), y unos pocos puntos cuando la CLI recodifica el PNG de un simulador o un emulador, con 804 px de ancho como máximo (el doble de los puntos de un iPhone); `png` es exacto, y solo hace falta cuando dos ejecuciones se comparan píxel por píxel. |
| `--no-app-events` | Con `--out`: no lee la lista de eventos propia de la app. Leerla puede encender el modo de depuración del seguimiento de la app, que a veces dibuja algo en pantalla; las capturas que dos ejecuciones comparan no deberían tenerlo. |
| `--video` | Con `--out`: filma cada caso. Si el host filma (lo dice en `hello` con su comando `record`), filma él. Un simulador se filma con `xcrun simctl io recordVideo`, y un emulador o un teléfono Android con `adb shell screenrecord` (hasta 3 minutos), y el archivo se trae al terminar el caso. El host sin pantalla incluido no dibuja nada, así que ahí no hay video. Si el host está en otra máquina, filma allá y el CLI trae la película al directorio de la ejecución. Cada paso indica en qué segundo empezó. Si hay ffmpeg instalado, cada película se vuelve a codificar en H.264 con 804 px de ancho como máximo y se guarda solo si queda más liviana (las de un simulador quedan en cerca de un décimo). |
| `--video-fps <n>` | Cuadros por segundo del video. Por defecto `30`. |
| `--video-scale <n>` | Píxeles por punto del video, donde el host puede elegirlo. En FastSim, de 1 a 3; si no lo indicas, 2. |
| `--video-touches` | Con `--video`, guarda dónde tocó o deslizó cada paso, para que el reporte lo marque sobre el video. |
| `--report <file>` | Agrega al archivo una línea de JSON por caso. |
| `--events <dir>` | Guarda lo que la app envió a su analítica, por caso, en `<dir>/<id del caso>/events.jsonl`. |
| `--seen <dir>` | Dónde escribir `<id del caso>.json` con las pantallas por las que pasó cada caso aprobado y la pantalla después de cada paso. Lo leen `case coverage` y `case new`. Por defecto `.lynkeus/seen`. |
| `--flakes <file>` | El registro de cómo le fue a cada caso a lo largo de las ejecuciones. Por defecto `.lynkeus/flakes.json`. |

Opciones para el reporte y las trazas del backend:

| Opción | Qué hace |
|---|---|
| `--push` | Con `--out`: sube la ejecución al servicio de reportes e imprime la dirección del reporte. El reporte se crea al empezar la ejecución y se va llenando caso por caso, así que su dirección funciona desde el primer caso. Si un envío falla, se reintenta al final. Un servicio de reportes anterior a esto recibe la ejecución entera al terminar, como antes. Se activa solo con `report.push.caseRun`; entonces `--out` es, si no lo das, una carpeta en `.lynkeus/runs/push/`. Una subida que falla, o una clave que falta, no cambia los resultados ni el código de salida, y una línea dice cómo reintentar. |
| `--no-push` | No sube esta ejecución, diga lo que diga `report.push`. |
| `--project <name>` | El proyecto bajo el que se archiva al subirla. Por defecto, `report.project` y, si no, el nombre de la carpeta de la app. |
| `--traces` | Escucha las trazas de OpenTelemetry del backend (OTLP sobre HTTP) y guarda, bajo cada paso, lo que el backend hizo por él. El backend tiene que exportar a `http://localhost:<traces-port>` con `OTEL_EXPORTER_OTLP_ENDPOINT`. |
| `--traces-port <port>` | El puerto donde escucha `--traces`. Por defecto `4318`. |

Opciones para seguir una ejecución larga:

| Opción | Qué hace |
|---|---|
| `--budget <s>` | Detiene la ejecución pasados estos segundos, igual que `case stop`: no arranca ningún caso más y la respuesta nombra los que no llegaron a correr. Por MCP vale 1500 salvo que se pase otro valor; `0` es sin límite. |
| `--left` | Retoma la última corrida que se detuvo, ya sea por `--budget`, por `case stop` o con Ctrl-C: ejecuta solo los casos a los que no llegó, en los destinos que le quedaron pendientes. Si hay más de una corrida detenida, o la detuvo otro proceso de Lynkeus que sigue abierto, no elige por ti: muestra qué dejó cada una y te pide que nombres los archivos o la carpeta que quieres terminar. |
| `--progress <json\|none>` | Cómo dice la ejecución dónde va, además del archivo `progress.ndjson` que escribe siempre. `json` imprime los eventos por la salida estándar, uno por línea, y el resumen pasa a la salida de error. `none` quita la línea de estado de la terminal. Ver [Seguir una ejecución larga](#seguir-una-ejecución-larga). |
| `--leave-open` | Deja abierta la app del caso en la pantalla donde termina, para que una persona la mire y la use. Vale para un solo caso y un solo job. No corre el `teardown` y los mocks del caso siguen activos. En una Mac, Lynkeus FastSim muestra la app en una ventana. La cierra `lynkeus case close`, o el siguiente `--leave-open`. |
| `--shot <archivo\|carpeta>` | Guarda una imagen de la pantalla en la que termina cada caso, antes de su `teardown`. Con un solo caso acepta un archivo `.png`; con varios, una carpeta donde deja un `<id>.png` por caso. La respuesta dice dónde quedó cada imagen. |
| `--pace <ms>` | Espera ese tiempo después de cada paso de la app, para poder seguir el caso con la vista. Por defecto no espera nada. |
| `--no-backend` | No levanta el backend declarado en `backend` aunque no responda. |

Opciones para ejecutar en paralelo:

| Opción | Qué hace |
|---|---|
| `--jobs <n>` | Cuántos casos a la vez, cada uno en su propio host. Por defecto `1`. Un caso con `exclusive: true` en su encabezado corre solo: [más abajo](#casos-que-corren-solos). |
| `--ports <list>` | El puerto del driver para cada job, separados por comas: es adonde se conecta su host. Con `--on`, uno por job en cada destino de host. Si no la das, Lynkeus elige puertos libres. |
| `--host-command <command>` | Un comando que arranca un host nuevo para cada caso y lo detiene después. `{port}` se reemplaza por el puerto al que se conecta el host, `{job}` por el número de job, `{lynkeus}` por esta misma CLI y `{seed}`, `{locale}`, `{time-zone}` y `{epoch}` por los [datos de arranque](#datos-de-arranque) de la ejecución (vacíos si no los fijaste). Con `{lynkeus}`, `LYNKEUS_PORT={port} {lynkeus} headless start` funciona aunque el proyecto no tenga `lynkeus` instalado, por ejemplo cuando corre con `npx -y lynkeus@…`. |
| `--keep-hosts` | Con `--host-command`: en lugar de un host por caso, arranca el host de cada job una sola vez y lo conserva para todos los casos del job. Antes de cada caso lo revisa y lo arranca de nuevo si terminó, si su app dejó de contestar o si su heap pasó de `--host-heap`. Un caso que falló porque su host murió lo dice. Con Lynkeus FastSim cada caso sigue teniendo su propio host. |
| `--fresh-hosts` | Arranca un host headless para cada caso. Sin esta opción, `--host` y `--on headless` conservan el host de cada job y lo reinician entre casos, pero lo que la app guarda a nivel de módulo (un store, una caché, una bandera que se fija al importar) pasa al caso siguiente. Es más lento. Si un caso falla en un host conservado después de que otro corrió ahí, la corrida lo avisa y sugiere esta opción. |
| `--host-timeout <ms>` | Cuánto puede tardar en conectarse un host que arranca la ejecución, conservado o de un solo caso (un host headless primero compila la app, y eso es lo lento). Si no se conecta a tiempo, su job termina y los casos que faltaban no corren. Por defecto `600000`. |
| `--in-order` | Con `--jobs`: toma los casos en el orden dado, en lugar de empezar por los más largos. |
| `--ahead <n>` | Prepara hasta esa cantidad de `setup` por adelantado mientras otros casos corren. `0` significa ninguno. Por defecto `0`. |
| `--idle <share>` | Con `--ahead`: empieza un `setup` solo mientras esa fracción de la CPU esté libre. Por defecto `0.25`. |

Con `--on targets`, un caso cuyo `targets:` no incluye alguno de los destinos de la corrida se saltea en ese destino. Los casos salteados no entran en la cuenta del destino: la línea dice `12/14 passed, 3 skipped (not among their targets, out of the count)`, y `run.json` los guarda aparte, en `totals.skipped` y en `skipped`, cada uno con su motivo. El `report.html` local también muestra cuántos fueron.

Un aviso que se repite igual en cada corrida (un cliente HTTP nativo del que depende la app, un evento que un caso dejó de mandar) se muestra completo una sola vez. En las corridas siguientes queda en una línea que dice que ya se mostró, y los cambios de eventos ya avisados se agrupan en una sola línea. Con `--verbose` vuelven a salir completos. Lynkeus anota lo que ya dijo en `.lynkeus/notices.json`; si borras ese archivo, vuelve a decir todo. Dentro de una misma sesión (un servidor MCP, una sesión del CLI), la lista de valores nativos, los hosts sin red y los motivos de los fallos salen completos una sola vez, con `--verbose` o sin él.

```bash
# Un caso, alojando la app en Node durante la ejecución
lynkeus case run cases/gift.md --host

# Toda la suite, con evidencia y reporte publicado
lynkeus case run --out run --screenshots --video --push

# Cuatro casos a la vez, cada uno en su host
lynkeus case run --jobs 4 --ports 8123,8124,8125,8126 \
  --host-command 'LYNKEUS_PORT={port} {lynkeus} headless start'
```

Si mezclas opciones que dependen unas de otras, el comando lo dice y no ejecuta nada. Estos son los mensajes:

- `--screenshots and --video keep what they take in the run directory: add --out <dir>`
- `--push uploads the run directory: add --out <dir>`
- `--jobs and --host-command need a driver port per job: --ports with <n>`, cuando `--ports` trae menos puertos que `--jobs`. Sin `--ports`, el comando elige puertos libres.
- `port <n> is already in use by another process …`, cuando otro proceso (un `lynkeus mcp`, por ejemplo) ya escucha en uno de los puertos de `--ports`. Se comprueba antes de arrancar los hosts.
- `--progress x: json or none`, cuando `--progress` recibe otro valor.
- `the FastSim bundle at … is older than …`, cuando el código de la app cambió después de empaquetarla para [Lynkeus FastSim](/es/guides/fastsim/) y no se pudo volver a empaquetar. Normalmente el comando lo hace solo antes de empezar; este mensaje trae el comando que hay que ejecutar.

#### Seguir una ejecución larga

Una suite de cientos de casos tarda horas. `case run` dice dónde va de tres maneras.

**`progress.ndjson`.** Mientras corre, escribe un evento por línea en `<out>/progress.ndjson` (o en `.lynkeus/last-run.progress.ndjson` si no usas `--out`):

- `run-start`: la ejecución con todos sus casos, en el orden en que los toman los jobs, y cuánto tardó cada uno la última vez que pasó.
- `case-start` y `case-end`: cada caso al empezar y al terminar, con su job, su intento y su host (`port 8124`, o `headless`).
- `step`: cada paso, con su lugar en el caso y la sección numerada en que está.
- `report`: la dirección del reporte, cuando se usa `--push`.
- `run-end`: lo que pasó, lo que falló y cuánto duró.

Con `--progress json`, los mismos eventos salen por la salida estándar, para que los lea un programa.

**La línea de estado.** En una terminal, la ejecución mantiene una línea debajo de su salida: casos hechos y fallidos, tiempo transcurrido y tiempo que falta, y qué corre cada job y en qué sección. El tiempo que falta se calcula con lo que tardó cada caso la última vez que pasó (el registro de `--flakes`) y, donde no hay historia, con el promedio de los casos de esta ejecución. Un ejemplo con dos jobs:

```text
12/40 ✅11 ❌1 │ 14 min · ~31 min left │ 1: checkout-gift §3 Un PIN equivocado · step 9/14 │ 2: settings-dark-mode setup · step 2/3
```

La línea solo aparece si la salida de error es una terminal y la variable `CI` no está definida. `--progress none` la quita siempre, y `--progress json` también.

**`lynkeus case status`.** Lee ese mismo archivo desde otra terminal, durante la ejecución o después. Ver [`lynkeus case status`](#lynkeus-case-status).

#### Secciones numeradas

Un comentario de los pasos que empieza con un número abre una sección: `# 3 Un PIN equivocado`. Los pasos que siguen, hasta el próximo comentario así, pertenecen a ella. El evento `step` de `progress.ndjson`, la línea de estado y el reporte la nombran (`3 Un PIN equivocado`), de modo que un caso largo se lee por secciones. Está explicado en [Formato de un caso](/es/reference/case-format/#secciones-numeradas).

#### Casos que corren solos

Con `--jobs`, los casos corren uno al lado del otro y comparten el backend. Un caso que cambia lo que ven todos (un flag global, un ajuste para todos los usuarios) rompe a los que corren a su lado. Un caso con `exclusive: true` en su encabezado espera a que terminen los casos en curso, no deja empezar a ningún otro hasta que termina, y su `setup` nunca se prepara por adelantado con `--ahead`. Un caso que espera para correr solo pasa antes que los pedidos después de él. Mientras espera, la ejecución lo dice: `… <id> runs alone: waiting for the cases in flight to end`.

#### Datos de arranque

Hay cuatro datos que la app tomaría de la máquina donde corre y que una ejecución puede fijar: una `seed` para los valores al azar, el idioma (`locale`), la zona horaria y el `epoch`, el instante en que empieza el reloj de la app. Cada uno sale de su opción, y si no está, de `launch` en [`lynkeus.config.json`](/es/reference/configuration/#arranque), y si tampoco, de su variable de entorno. Un valor que no sirve (`--time-zone Marte/Base`) detiene la ejecución antes de empezar, con código `2`.

Qué hace cada host con ellos:

| Host | seed | locale | zona horaria | epoch |
|---|---|---|---|---|
| Sin pantalla (`--host`) | `Math.random` repite desde el mismo punto al arrancar y tras cada caso | lo responde `react-native-localize` | el proceso del host corre en esa zona (`TZ`) | `Date` empieza ahí y sigue corriendo; `lynkeus clock --reset` vuelve a ese instante |
| `--host-command` | va en el entorno y en `{seed}` | `{locale}` | `{time-zone}` | `{epoch}` |
| Lynkeus FastSim (`--on fastsim:*`) | igual que `--host-command` | la app arranca en ese idioma | igual que `--host-command` | igual que `--host-command` |
| Simulador o emulador ya conectado | solo los `{{random.*}}` de los casos: el `Math.random` de la app no cambia, por eso `seed` figura en `launch.unsupported` | no se aplica | no se aplica | no se aplica |

Un host que arranca `--host-command` recibe `LYNKEUS_SEED`, `LYNKEUS_LOCALE`, `LYNKEUS_TIME_ZONE` (y `TZ`) y `LYNKEUS_EPOCH` en su entorno, además de los marcadores del comando. [Lynkeus FastSim](/es/guides/fastsim/) los usa como valores por defecto. Un simulador o emulador que solo está conectado conserva la zona horaria y el reloj del Mac; la ejecución anota en `launch.unsupported` de `run.json` los datos que no pudo pasar. Por stderr solo avisa de los que pidió con sus propias opciones: `launch` en la configuración es para los hosts, y no se repite como advertencia en cada corrida en un dispositivo. Sin opciones y sin `launch`, `run.json` no lleva nada de esto.

Además, un caso puede poner su propio reloj con `launch` en su encabezado, sea una hora del día o un instante. Ese reloj reemplaza el `epoch` de la corrida solo para ese caso: lo explica [El reloj de un caso](/es/reference/case-format/#el-reloj-de-un-caso).

```bash
lynkeus case run --host --out run --seed 1 --locale es-ES --time-zone Europe/Madrid --epoch 2026-03-01T09:00:00Z
```

#### Si el host se cae

Con `--host`, el host de la ejecución puede morir en un caso (se quedó sin memoria, un fallo nativo) o quedar vivo sin su app. Antes de cada caso, `case run` revisa el host y, si ya no sirve, lo arranca de nuevo; si no lo hiciera, todos los casos siguientes fallarían con `No app attached` sin haber llegado a la app.

- El caso que perdió el host sigue fallando, y sus razones dicen cómo terminó el host, con sus últimas palabras y su log.
- Un host arrancado de nuevo escribe un log propio, de modo que el del host muerto conserva por qué murió.
- Antes de cada caso se le pregunta además cuánto heap usa (aparece una línea `host: heap 1520 MB of 4096 MB` en el log). Si pasa de `--host-heap` por ciento de su límite (60 si no dices otra cosa), se arranca de nuevo antes de empezar el caso, para que ninguno empiece en un host a punto de quedarse sin memoria.

Con `--jobs` y `--host-command` sin `--keep-hosts`, cada caso ya tiene un host nuevo, y esto no aplica. Con `--keep-hosts`, la misma revisión se hace por job: el host de un job que murió se arranca de nuevo antes del caso siguiente, y solo se pierde el caso que lo tenía, no todos los que venían después.

### `lynkeus evidence`

```bash
lynkeus evidence [files]… [--on <destinos>] [--host] [--out <carpeta>] [--no-video] [--video-touches] [--push] [--no-push] [--jobs <n>] [--budget <s>] [--fresh-hosts]
```

Corre los casos guardando todo lo que una persona revisa (una captura después de cada paso, un video por caso y `report.html`) y en la respuesta pone solo lo necesario para encontrarlo:

- dónde quedó cada `report.html` (uno por destino si usas `--on`);
- una línea por caso con su resultado en cada destino y, si falló, en qué destino, en qué paso y la primera línea del error. Si un caso pasó recién al segundo intento, en ese destino dice `✅ (2nd attempt)` y a continuación cómo falló el primero;
- si la corrida terminó sin correr todos los casos (se acabó el presupuesto, alguien usó `case stop` o no pudo seguir), la línea que lo avisa, cuántos casos quedaron sin correr en cada destino y cuáles son. Antes eso solo aparecía al final de `answer.txt`;
- las capturas sospechosas: una acción (`app.press`, `app.type`, `app.swipe`, `app.back`, `app.nav`, `app.deeplink`) cuya captura es idéntica a la del paso anterior, o sea que no cambió nada en pantalla; una acción cuya captura se tomó cuando la pantalla de la app todavía decía lo mismo que antes del paso. En un simulador o emulador el toque llega al JavaScript de la app un instante después, así que antes de la captura de una acción se espera hasta un segundo a que la pantalla cambie, y un render anterior al toque (el de un paso previo que llegó tarde) no cuenta como efecto de la acción. Si pasado ese segundo sigue igual, la captura aparece en la lista: la acción no cambió nada de lo que la app lista, o su efecto llegó más tarde. Hay pantallas en las que algo cambia sin que nadie lo toque, como un saldo que va sumando decimales. Ahí, un texto que sigue cambiando entre lecturas después de la acción no entra en la comparación, y tampoco las zonas de la imagen que se mueven entre la captura y otra tomada 300 ms después. Así, un toque perdido en esa pantalla aparece igual, con lo que se dejó afuera (`apart from 1 text(s) that change by themselves`). Un texto que la acción cambió y que después queda quieto sí cuenta como cambio. Además, una captura tomada mientras la app estaba inactiva o en segundo plano en un simulador o emulador, que muestra una vista del sistema u otra app en lugar de la tuya, o con la app activa pero tapada por una vista que no dibujó ella (la hoja de iOS para guardar la contraseña); y una captura que un host tomó mientras su pantalla todavía se movía. Antes de cada captura, a un host con reloj propio (Lynkeus FastSim) se le pide que espere a que la pantalla quede quieta, hasta 1,5 s en su reloj, sin gastar tiempo real: el árbol puede estar asentado mientras todavía se dibuja el espacio del teclado o una animación de layout. Una captura cuya pantalla nunca quedó quieta aparece en esta lista. Y si un caso corrió en dos destinos, el primer paso en que la pantalla de uno queda más abajo que la del otro, como si uno dibujara una franja (una cabecera de navegación, por ejemplo) que el otro no tiene. Entre plataformas distintas solo cuenta una franja tan alta como una cabecera.

Por debajo es `case run --out <carpeta> --screenshots --video`, en los destinos que diga `--on` (igual que en [`case run`](#lynkeus-case-run)), en la app conectada, o sin pantalla con `--host`. La corrida queda en `.lynkeus/runs/evidence/<hora>` salvo que `--out` diga otra cosa, y ahí mismo se guarda la respuesta completa de la corrida en `answer.txt`.

Cada caso tiene además una hoja de contacto, `<caso>/contact.jpg`: sus capturas reducidas y numeradas por paso, lo bastante liviana para que un agente la lea en lugar de las capturas (requiere `sharp`, que se instala por defecto donde compila). Si un caso se reintentó, cada intento queda en su carpeta (el segundo en `<caso>.2/`), con su propia hoja de contacto y su propia película; antes, las capturas del primer intento terminaban guardadas junto a las del reintento. La respuesta muestra solo las primeras capturas marcadas, y `answer.txt` las tiene todas, de todos los intentos. La cuenta de capturas marcadas que da la respuesta también incluye todos los intentos.

Los casos corren de a uno. Con `--jobs <n>` corren varios a la vez, como en `case run --jobs`, cada uno en su propio host; por eso hace falta `--on` con un destino de FastSim o headless, o `--host`. Un simulador o emulador incluido en `--on` sigue corriendo de a un caso.

Grabar video y sacar una captura por paso le agrega carga al host. Un paso que en `case run` pasa justo (un toque apenas después de iniciar sesión, una llamada al backend que tarda casi todo su `timeoutMs`) puede fallar en `evidence`. Antes de culpar a la app, dale margen a ese paso: más `timeoutMs`, o un `app.wait` por lo que necesita.

| Opción | Qué hace |
|---|---|
| `--on <destinos>` | Como en `case run --on`. Sin ella, la app conectada. |
| `--host` | Levanta la app en Node para la corrida. No va con `--on`. |
| `--out <carpeta>` | Dónde guardar la corrida. |
| `--no-video` | Solo capturas, sin video. |
| `--video-touches` | Guarda los toques y deslizamientos de cada paso, y el reporte en la web los señala mientras corre la película. Lo mismo que en `case run`. |
| `--push` | Sube la corrida al servicio de reportes y muestra su dirección. Se activa solo con `report.push.evidence`. |
| `--no-push` | No sube nada, diga lo que diga `report.push`. |
| `--jobs <n>` | Cuántos casos a la vez, cada uno en su host. Con `--on` o `--host`. |
| `--budget <s>` | El mismo tope de tiempo que en `case run`: pasados esos segundos la corrida se detiene y dice qué casos faltaron. Por MCP son 1500 si no indicas otro valor; con `0` no hay tope. |
| `--fresh-hosts` | Un host headless nuevo para cada caso, como en `case run`. |

### `lynkeus case close`

```bash
lynkeus case close
```

Cierra la app que dejó abierta `case run --leave-open`. Si no hay ninguna, lo dice y termina con código 0.

### `lynkeus case status`

```bash
lynkeus case status [dir] [--json]
```

Dice dónde va una ejecución de casos: cuántos están hechos, qué corre cada job y en qué sección, y cuánto tiempo falta.

Lee el `progress.ndjson` que escribe `case run`: en el directorio que le des (el `--out` de la ejecución) o, sin argumento, el de la última ejecución del proyecto. Funciona mientras la ejecución sigue, desde otra terminal o desde un cliente MCP, y también después. Una ejecución cuyo proceso desapareció sin terminar lo dice. El tiempo que falta sale de lo que tardó cada caso la última vez que pasó y, si no lo hay, de los casos de esta ejecución.

| Argumento | Qué es |
|---|---|
| `dir` | Opcional. El directorio de la ejecución (el `--out` de `case run`) o su `progress.ndjson`. Por defecto, la última ejecución de esta carpeta. |

| Opción | Qué hace |
|---|---|
| `--json` | Lo mismo como un objeto, para un programa. |

```text
running: 12 of 40 cases done (✅ 11, ❌ 1, 1 retried), started 14 min ago; about 31 min left (from past runs)
  job 1: checkout-gift on port 8123, 52s in — §3 Un PIN equivocado · step 9/14: app.press "#pin-confirm"
  job 2: settings-dark-mode on port 8124, 6s in — setup · step 2/3: create_user
failed: checkout-pin
progress: run/progress.ndjson
```

El primer renglón empieza con `running`, `finished` o `stopped`. Sin ejecución previa, dice `no run here yet: …` y termina con código `1`. Por MCP es la herramienta `case_status`, y `case_run` envía notificaciones de progreso MCP a un cliente que pase un token de progreso.

### `lynkeus case stop`

```bash
lynkeus case stop [dir]
```

Detiene una corrida de casos en marcha. El paso en curso termina y no empieza ninguno más; los hosts que arrancó la corrida se apagan y sus puertos quedan libres. Conservas el resultado de lo que alcanzó a correr, y `case status` la muestra como detenida. Con [`case run --left`](#lynkeus-case-run) retomas los casos que faltaron.

Si no le dices cuál, detiene todas las que lanzó este servidor MCP o esta sesión. Si no hay ninguna, detiene la última del proyecto, aunque la haya lanzado otro proceso: ese proceso se entera en menos de un segundo, y el comando espera a que lo confirme. Por MCP es la herramienta `case_stop`.

| Argumento | Qué es |
|---|---|
| `dir` | Opcional. El directorio de la ejecución (el `--out` de `case run`) o su `progress.ndjson`. |

### `lynkeus case prepare`

```bash
lynkeus case prepare [files]… [--prepared <dir>] [--jobs <n>] [--ahead <n>] [--idle <share>]
```

Ejecuta el `setup` de los casos antes que ellos, para que cada uno arranque directamente en su primer paso.

Está pensado para una suite que lanza `case run --prepared <dir>` una vez por caso. Arráncalo primero, con los mismos casos y en el orden en que van a correr, y déjalo corriendo. Solo adelanta los `setup` hechos únicamente con fixtures del proyecto. Si un caso empieza antes de que su `setup` esté listo, lo ejecuta él mismo y `case prepare` lo saltea.

Avisa al servidor de fixtures de que trabaja por adelantado (con el comando `lynkeus.ahead`), para que el servidor pueda darle menor prioridad que a los casos en curso.

| Argumento | Qué es |
|---|---|
| `files` | Opcional, repetible. Los casos, en el orden en que van a ejecutarse. Por defecto, todos los `.md` bajo `cases.dir`. |

| Opción | Qué hace |
|---|---|
| `--prepared <dir>` | Dónde dejar los `setup`. El directorio se vacía primero. Por defecto `.lynkeus/prepared`. |
| `--jobs <n>` | Cuántos `setup` se hacen a la vez. Por defecto `1`. |
| `--ahead <n>` | Cuántos `setup` listos y sin usar se mantienen, como máximo. Por defecto `4`. |
| `--idle <share>` | Empieza un `setup` solo mientras al menos esa fracción de la CPU esté libre, de 0 a 1. Por defecto `0.25`. |

### `lynkeus case init`

```bash
lynkeus case init [--force]
```

Escribe un caso de ejemplo, la referencia del formato y un servidor de fixtures del que partir.

| Opción | Qué hace |
|---|---|
| `--force` | Sobrescribe lo que ya exista. |

### `lynkeus case coverage`

```bash
lynkeus case coverage [--route <Route>] [--seen <dir>]
```

Dice a qué pantallas de la app llegan caminando los casos, a cuáles solo saltan, cuáles no toca ninguno y cuáles nombra algún caso que la app ya no tiene.

Una pantalla cuenta como tocada cuando un caso va a ella (`app.nav`), la espera (`app.wait`), la comprueba (`app.see: { route }`), o pasó por ella en su última ejecución aprobada (lo guarda `case run` en `.lynkeus/seen`). Solo cuentan las ejecuciones en los destinos del caso (`cases.targets`, o el `targets:` del propio caso): si pasó o falló en otro, como headless en un proyecto que declara solo dispositivos, no suma ni resta, y la respuesta dice cuántos casos pasaron únicamente ahí. Si la última ejecución de un caso falló, de ese caso cuenta solo lo que alcanzó antes del paso que falló. Una pantalla que nombra recién desde ese paso (por ejemplo, una espera que se agotó) nunca se alcanzó: no suma y aparece aparte, junto al caso. Las pantallas salen del grafo de rutas, que se arma solo la primera vez y se rehace cuando el código cambia.

La cifra con la que empieza son las pantallas a las que se llega caminando, es decir, después de algo que haría una persona: tocar, deslizar, escribir, volver atrás, abrir la app o pasar por una macro de inicio de sesión. Lo deduce de los pasos y de la pantalla en que quedó la app tras cada paso de la última ejecución aprobada. Si todos los casos llegan a una pantalla solo como destino de `app.nav`, y después solo miran, esa pantalla está alcanzada con un salto: va en una línea aparte y en `jumped` dentro de `--json` (junto a `walked`). Abrirla de golpe demuestra que se dibuja, no que alguien sepa llegar. Saltar con `app.nav` a la pantalla donde empieza un recorrido no es problema: las pantallas a las que llevan los toques siguientes cuentan como caminadas.

La cifra se calcula sobre las pantallas a las que una persona puede llegar. Las que nada abre quedan fuera y se listan con la evidencia: muerta (dead) si ninguna navegación, enlace profundo, pestaña o menú lateral la abre y ninguna corrida pasó por ella; solo de desarrollo (dev-only) si el navegador la registra únicamente en compilaciones de desarrollo (bajo `__DEV__` o una comprobación del entorno) o solo la abre código de desarrollo; menú de desarrollo (dev-menu) si solo se llega desde una opción del menú de desarrollo de React Native. Cuando la app además navega a rutas cuyo nombre arma en tiempo de ejecución (con lo que trae una push, por ejemplo), la salida dice dónde, porque alguna de esas puede abrir una pantalla marcada como muerta. Con [`cases.coverage`](/es/reference/configuration/#casescoverage) vuelves a contar una ruta (`include`) o sacas otra explicando por qué (`exclude`). En `--json` están `figure`, `unreachable` y `excluded`. El grafo de rutas guarda esto desde el formato 3; uno anterior se rehace antes.

Si tres o más archivos de casos abren su `setup` o sus pasos con los mismos pasos de la app (dos como mínimo; da igual el orden de las claves, los espacios y `timeoutMs`), termina con un aviso: qué casos, cuántos pasos y la entrada para `cases.macros` que los reúne en un paso. El nombre propuesto describe lo que hacen los pasos (el último toque que inicia sesión, registra o crea algo; si no hay ninguno, la pantalla donde terminan). Cuando los pasos leen un alias que cada caso crea en su `setup`, la macro lo recibe como parámetro del mismo nombre: se llama con `- app.signIn: { u: u }` y por dentro usa `{{param.u.email}}`. Si una macro declarada ya tiene esos pasos, el aviso la nombra. Sin repetición no hay aviso.

Si menos del 80 % de las pantallas se alcanzan caminando, en lugar de las listas simples termina con qué recorrer después, empezando por lo más barato. Cada línea junta las pantallas sin tocar o alcanzadas con un salto que están a uno, dos o tres toques de una misma pantalla a la que ya se llega caminando (si todavía no hay casos, de `cases.start` o de la primera pantalla), según el grafo de rutas y los caminos que registró `crawl`, y nombra la macro que deja la app en esa pantalla. Debajo de `walk it:` da, para cada una, los toques que llevan hasta ella desde una pantalla caminada, los mismos que da [`map plan --to <Ruta>`](#lynkeus-map-plan). No escribe ningún caso. Al final van las pantallas a las que no se conoce camino: `crawl` desde una pantalla cubierta encuentra los toques, y las que necesitan datos o un estado del backend que no puedes generar son las que hay que informar. La última línea recuerda que `smoke` abre todas las pantallas en una sola ejecución, para cuando solo importa que cada una abra. Con `--json` lo mismo va en `next`. Después vienen las pantallas que parecen depender de un estado del backend. Para cada una dice qué petición de las últimas corridas (la de `smoke` más reciente o los pasos de las corridas de casos más nuevas) respondió con error o sin nada que mostrar, como `[]` o un objeto con todas sus listas vacías, sea en esa pantalla o en una cuyo archivo la abre. También sugiere los fixtures cuyo nombre, resumen o `produces` comparten las palabras menos comunes de la pantalla, de sus archivos y de esa petición. Es una suposición que conviene revisar con `fixtures describe`; en `--json` va bajo `needs`. Cuando el texto corta una lista, dice cuántas faltan y cómo verlas todas: con `--json`, o por MCP pasándole `json: true` a la herramienta `case_coverage`, que devuelve el mismo objeto.

| Opción | Qué hace |
|---|---|
| `--route <Route>` | Solo esta pantalla: los casos que la tocan. |
| `--seen <dir>` | Dónde guardó `case run` las pantallas de los casos aprobados. Por defecto `.lynkeus/seen`. |

### `lynkeus case impact`

```bash
lynkeus case impact [--base <ref>] [--depth <n>] [--seen <dir>] [--files]
```

Dice qué casos alcanzan los cambios de una rama, para ejecutar solo esos, y qué pantallas alcanzadas no cubre ningún caso.

Cruza las pantallas que toca o importa el diff contra `--base` (las mismas que encuentra `map check`) con lo que cubre cada caso (lo que encuentra `case coverage`).

Si lo que cambió es una tabla de textos (un archivo de objetos literales de textos, con listas de textos o sin ellas, como las traducciones), solo cuentan los casos cuyos pasos (o las macros que llaman) nombran un texto cambiado, el viejo o el nuevo, o un testID escrito en el elemento que muestra una clave cambiada. Un paso nombra un texto si lo busca en la pantalla (`app.see`, `app.wait`, `app.press`, `app.swipe` o el `target` de `app.type`): entero, dentro de uno más largo, o una parte con `contains: true`. El `title` de una push, el cuerpo de un mock o lo que escribe `app.type` son datos que el caso le da a la app y no cuentan: "Reward" como título de una push no alcanza un "Rewards earned" cambiado. Los demás casos de las pantallas que lo muestran no aparecen, y una de esas pantallas por la que no pase ninguno de esos casos figura como alcanzada y sin caso que la toque. Una clave se da por nombrada si algún archivo la escribe entera (`t('screens.profile.title')` o `t('screens:profile.title')`), o si escribe solo el final y el mismo archivo fija el resto como espacio de nombres o prefijo: `useTranslation('screens.profile')`, `withTranslation('screens')` o `{ keyPrefix: 'profile' }`, seguido de `t('title')`. Cuando ninguna fuente nombra una clave cambiada de ninguna de esas formas, o el archivo tiene un valor que no es un texto (un número, algo calculado), cuentan todos los que importan el archivo y una línea explica por qué. Si en un archivo solo cambiaron testIDs, etiquetas de accesibilidad, comentarios o formato, no alcanza ninguna pantalla: alcanza los casos cuyos pasos (o macros) nombran un testID cambiado, viejo o nuevo, o el texto de una etiqueta cambiada. `map check`, `map impact` y `ci --affected` hacen lo mismo.

Si git no puede hacer el diff (porque `--base` no es una referencia de ese checkout, o porque el checkout es superficial y no tiene el punto donde la rama se separó de la base), `case impact`, `map check` y `ci --affected` fallan con código de salida 1. El error trae el mensaje de git y cómo resolverlo: `git fetch origin <rama>`, `git fetch --unshallow`, o `fetch-depth: 0` en `actions/checkout`. Por MCP, `case_impact` responde con ese error. Nunca informan que no cambió nada, porque eso daría por buena una rama que nadie probó.

No cuenta un archivo cuyo único cambio es lo que `lynkeus init` escribe en la app: el montaje del agente en la entrada, el `blockList` de Metro para `.lynkeus` y el plugin de Babel del token. Una línea lo nombra. Antes, el montaje sin commitear en `index.js` dejaba todos los casos como "afectados". `map check` y `ci --affected` también lo dejan afuera. Si el archivo tiene además un cambio propio, sí cuenta.

También corren los casos que el diff toca directamente, cubran las pantallas que cubran: los archivos de casos cambiados o nuevos, los que llaman a una macro cuyos pasos cambiaron en `lynkeus.config.json`, y todos cuando ese archivo cambia con qué corren (`launch`, `apiUrl`, `entry`, `cases.targets`, `cases.nativeMocks`, `cases.fixtures`, `cases.interruptions` y similares) o cambia el servidor de fixtures o la entrada del host sin pantalla. Lo que solo usan los reportes (`report`, `ci`, `device`) no cambia nada. `lynkeus ci --affected` hace lo mismo.

Si el cambio alcanza alguna pantalla, también se listan los casos sin registro en `--seen`, o cuyo registro no guardó ninguna pantalla (porque nunca pasaron aquí o porque el checkout es nuevo), con el motivo `no record of the screens it passes`: un caso puede llegar a una pantalla tocando botones, y eso no se ve en su texto. `ci --affected` hace lo mismo.

Para nombrar un texto solo valen los pasos que actúan sobre la app o llaman a una macro: los `app.*` y las macros. Lo que recibe un fixture del setup (`create_card: { card_type: virtual }`) son datos para el backend, así que un título cambiado que contiene `virtual` no alcanza ese caso. Cada caso que aparece por una tabla de textos trae el motivo: el texto, el archivo donde cambió y el paso que lo nombra, con sus palabras. Así una coincidencia falsa se ve enseguida. Si otra clave de la misma tabla tiene exactamente ese texto y se usa en la misma pantalla (en un archivo que también muestra la clave cambiada), debajo del caso aparece `another key on this screen shows the same text: <clave>`: el caso puede seguir pasando aunque la clave cambie.

| Opción | Qué hace |
|---|---|
| `--base <ref>` | La referencia de git contra la que se compara. Por defecto `main`. |
| `--depth <n>` | A cuántas importaciones de distancia un cambio sigue alcanzando una pantalla. Por defecto `4`. |
| `--seen <dir>` | Dónde guardó `case run` las pantallas de los casos aprobados. Por defecto `.lynkeus/seen`. |
| `--files` | Imprime solo los archivos de los casos, uno por línea. |

```bash
lynkeus case run $(lynkeus case impact --files)
```

### `lynkeus case new`

```bash
lynkeus case new <id> [--to <Route>] [--from <Route>] [--title <text>] [--write]
```

Redacta un caso para una pantalla: el camino hasta ella, el `setup` del backend para elegir y las comprobaciones que quedan por escribir.

Imprime un caso para terminar a mano: el encabezado con las preguntas que un lector necesita ver respondidas, un comentario con los nombres de las fixtures que ofrece el servidor del proyecto (lo que contesta a `lynkeus.describe`; qué estado necesita el caso lo decide quien lo escribe, y si el servidor sigue siendo el de ejemplo de `case init`, no aparece), el camino hasta la pantalla y un lugar para las comprobaciones.

El camino sale de un caso existente cuando alguno llega a esa pantalla: su `setup` y sus pasos hasta ahí, o con `--from` solo los pasos posteriores a esa pantalla, bajo un comentario que nombra el caso. Llega si en su última ejecución aprobada estuvo en la pantalla después de un paso (`.lynkeus/seen`) o si un paso va a ella, la espera o la comprueba; gana el camino más corto. Si ningún caso llega, son las pulsaciones desde `--from` que conoce `map plan`. Sin `--from`, se prefiere una macro del proyecto que pueda empezar desde cualquier lado (su primer paso es un comando de la app, un reinicio, un salto o una fixture) y que deje a la app en la pantalla, o en una desde la que no falten más pulsaciones que por el camino entero; después van las pulsaciones desde ahí. Un testID que el código ya no tiene no se redacta nunca: se descarta el camino aprendido o el de un caso que lo nombre. Las esperas se escriben `app.wait: { target: <Ruta>, timeoutMs }`, y una capa que se abre, `app.see: { layer: true }`.

| Argumento | Qué es |
|---|---|
| `id` | El id del caso, que también es el nombre del archivo: minúsculas, dígitos, puntos, guiones y guiones bajos. |

| Opción | Qué hace |
|---|---|
| `--to <Route>` | La pantalla de la que trata el caso. Obligatoria (sin ella, `case here` redacta uno desde la pantalla actual). |
| `--from <Route>` | Dónde empieza. Por defecto, `cases.start` de `lynkeus.config.json`. Si no hay ninguno de los dos, la pantalla que muestra la app conectada (en una sesión o por MCP) y, si no, la primera pantalla que declara el navegador; el borrador dice en un comentario cuál usó. |
| `--title <text>` | Qué puede hacer una persona ahí, como lo titulará el reporte. |
| `--write` | Lo guarda como `<carpeta de casos>/<id>.md` en lugar de imprimirlo. Nunca pisa un archivo que ya existe. |

### `lynkeus case here`

```bash
lynkeus case here <id> [--title <text>] [--write] [--host]
```

Redacta un caso a partir de la pantalla que la app muestra ahora, con comprobaciones que pasan tal como está.

Lee la pantalla de la app conectada y escribe un caso que llega hasta ahí igual que lo redacta `case new`: con los pasos de un caso que ya llega a esa pantalla (inicio de sesión incluido), o si no con los toques que conoce el mapa de rutas desde `cases.start`, o si no con `app.nav` a su ruta y una nota de que saltar solo funciona donde la ruta está montada (a una pantalla con sesión no se salta desde una app sin sesión). Después comprueba hasta tres de las cosas que hay en ella, primero `testID` y después textos. Es el primer caso de un proyecto que pasa en verde de inmediato, o el comienzo de uno para una pantalla.

| Argumento | Qué es |
|---|---|
| `id` | El id del caso, que también es el nombre del archivo. |

| Opción | Qué hace |
|---|---|
| `--title <text>` | Qué muestra el caso, como lo titulará el reporte. |
| `--write` | Lo guarda como `<carpeta de casos>/<id>.md`, sin pisar un archivo que ya existe. |
| `--host` | Arranca `headless start` para la lectura y lo detiene al terminar. |

### `lynkeus ci`

```bash
lynkeus ci [--affected] [--base <ref>] [--on-diff-error <fail|all>] [--jobs <n>] [--out <dir>] [--keep-up] [--dry-run] [--push] [--no-push]
```

Ejecuta la suite como lo hace un job de CI: levanta el backend y N hosts, reparte los casos entre ellos, genera el reporte y lo desmonta todo. El código de salida es el de la suite.

Lee la clave `ci` de `lynkeus.config.json` ([Configuración](/es/reference/configuration/#ci-ci)): los comandos que levantan y bajan el backend, la dirección que responde cuando ya puede servir, cuántos hosts y con qué comando, si sube el reporte y opciones extra de `case run`. Lynkeus no conoce tu backend: solo ejecuta lo que declares. Los hosts usan los primeros puertos libres a partir de `LYNKEUS_PORT` o de `port` de la configuración (`8123` si no hay ninguno); uno en el que ya escucha otro proceso, o que reservó otra ejecución, se salta y el comando lo avisa. Cuando la ejecución termina, falla o recibe SIGINT o SIGTERM, se detienen todos los hosts que arrancó, aunque `case run` haya muerto sin hacerlo, y la ejecución va con `--screenshots` y con `--out`. `lynkeus ci` no levanta los hosts por su cuenta: se los pasa a `case run` con `--host-command … --keep-hosts`, así que un host que muere se lleva un caso y no todos los siguientes.

| Opción | Qué hace |
|---|---|
| `--keep-base-frames` | En la rama base: guarda en `.lynkeus/base-frames` las capturas de cada caso aprobado, para mostrar la falla de un pull request junto al mismo paso de ahí. |
| `--affected` | Ejecuta solo los casos que alcanzan los cambios contra `--base` (los que encuentra `case impact`). Si no hay ninguno, no ejecuta nada y lo dice. |
| `--base <ref>` | La referencia de git contra la que compara `--affected`. Por defecto `origin/main`. |
| `--on-diff-error <fail\|all>` | Qué hace `--affected` cuando git no puede comparar contra `--base` (una referencia que no existe, un checkout superficial sin la base): `fail`, el valor por defecto, hace fallar el job con el mensaje de git y la solución; `all` ejecuta todos los casos. |
| `--jobs <n>` | Cuántos hosts y jobs. Por defecto `ci.hosts.count` y, si no está, `2`. |
| `--out <dir>` | Dónde queda la ejecución. Por defecto `lynkeus-run`. |
| `--keep-up` | Deja el backend levantado al terminar. Los hosts terminan con la ejecución. |
| `--dry-run` | Dice lo que haría y no ejecuta nada. |

`--push` sube las ejecuciones (también se activa con `ci.push` o `report.push.ci`) y `--no-push` no sube nada. Una subida que falla queda dicha en el resumen del job, con cómo reintentar, y no cambia el código de salida.

También escribe en `<out>/comment.md` un comentario para el pull request con los casos que fallaron, su paso, la pantalla y el enlace al reporte cuando la ejecución se subió. Cuando existe `$GITHUB_STEP_SUMMARY`, escribe allí el resumen del job: cuántos casos pasaron, cuáles fallaron y el enlace al reporte. La guía de [CI](/es/guides/ci/#lynkeus-ci-todo-en-un-comando) lo muestra completo.

### `lynkeus ci setup`

```bash
lynkeus ci setup [--write] [--force]
```

Propone cómo ejecutar los casos en CI en cada pull request: qué CI encontró (escribe para GitHub Actions; a GitLab CI, CircleCI, Bitrise y EAS Workflows les dice qué hacer), el gestor de paquetes, los destinos, el runner, cuánto tarda, si hace falta un backend y los secretos con los comandos que los cargan. El tiempo sale solo de los casos que pasaron en los destinos de CI en esta máquina; el resto se cuenta aparte, y un aviso dice cuándo pasó menos de la mitad de los casos de un destino. Sin `--write` no escribe nada, y no escribe nada en absoluto (sale con 1) si `cases.targets` no nombra ningún destino que un job de CI pueda levantar. Está explicado en [Ejecutar en CI](/es/guides/ci/#deja-que-ci-setup-escriba-el-flujo). Por MCP es la herramienta `ci_setup`.

| Opción | Qué hace |
|---|---|
| `--write` | Escribe `.github/workflows/lynkeus.yml`. |
| `--force` | Lo sobrescribe, o lo escribe aunque otro flujo ya ejecute Lynkeus. |
| `--base-frames` | Ejecuta los casos también en los push a la rama por defecto, para que el comentario muestre la falla junto a cómo se veía ese paso ahí. Un job más por merge. |

### `lynkeus fixtures describe`

```bash
lynkeus fixtures describe [--fresh] [--search <palabras>]
```

Lista lo que sabe hacer el servidor de fixtures del proyecto: cada comando, qué crea o lee y sus parámetros. Es lo que hace falta mirar antes de escribir un caso.

Arranca el comando que nombra `cases.fixtures`, le pregunta `lynkeus.describe` e imprime cada comando con su resumen, sus parámetros, los estados que deja (`produces`) y un ejemplo. Un servidor que solo responde nombres muestra solo nombres, con una nota de que un `catalog` los describiría (ver [Fixtures](/es/guides/fixtures/)). Lo último que respondió (aquí o antes de una ejecución) se guarda en `.lynkeus` y se muestra durante un día sin arrancar el servidor.

| Opción | Qué hace |
|---|---|
| `--fresh` | Le pregunta al servidor aunque se haya descrito en el último día. |
| `--search <palabras>` | Solo los comandos que tienen alguna de esas palabras en el nombre, el resumen, los parámetros o `produces`, en singular o plural, con los que más coinciden primero. Si escribes el nombre exacto de un comando (`create_user`), aparece ese comando. Una palabra que tienen casi todos, como un parámetro `user` que reciben la mayoría, solo se usa si no buscaste nada más específico. |

### `lynkeus fixtures check`

```bash
lynkeus fixtures check
```

Dice si el servidor de fixtures del proyecto cumple el protocolo de fixtures. Arranca el servidor, le pregunta `lynkeus.describe` y comprueba la respuesta: que sea una lista de comandos, que ningún nombre esté dos veces, que la versión del protocolo la conozca esta versión de Lynkeus y que el servidor esté en pie. No cambia nada en el backend. Termina con código `1` si algo falla.

### `lynkeus report prune`

```bash
lynkeus report prune [dir] [--older <age>] [--dry-run]
```

Borra las ejecuciones que dejó `case run --out` en una carpeta y que terminaron hace más que cierto tiempo.

Mira la carpeta que le des, o cada carpeta que cuelga directamente de ella, y borra las que contienen una ejecución (`run.json` y `cases.jsonl`) más vieja que `--older`. No toca nada más. Los reportes ya subidos siguen en el servicio: esto solo libera disco.

| Argumento | Qué es |
|---|---|
| `dir` | Opcional. Una carpeta de ejecución, o la carpeta que contiene varias. Por defecto, la carpeta actual. |

| Opción | Qué hace |
|---|---|
| `--older <age>` | Qué antigüedad debe tener una ejecución: `7d`, `12h`, `30m`. Por defecto `7d`. |
| `--dry-run` | Lista lo que se borraría, sin borrar nada. |

Si prefieres no acumular carpetas, la clave `report.afterPush: "delete"` de [`lynkeus.config.json`](/es/reference/configuration/#reportes-report) borra la carpeta de la ejecución en cuanto el servicio tiene todos sus archivos.

### `lynkeus reports`

```bash
lynkeus reports <setup|list|history|flaky|push> [what] [--project <name>] [--all] [--events] [--push-on <list>] [--runs <n>]
```

Un solo comando para el servicio de reportes, que por MCP es la herramienta `reports`.

| Acción | Qué hace |
|---|---|
| `setup` | Escribe `report` en `lynkeus.config.json` y crea un archivo vacío para la clave, `.lynkeus/reports.env`, fuera de git; después dice dónde crear la clave y pegarla. Si el archivo ya existe, no lo reescribe. |
| `list` | Como `report list`. |
| `history <caso>` | Como `report history`. |
| `flaky` | Como `report flakes`. |
| `push <carpeta>` | Como `report push`. |

Ningún argumento recibe la clave y nada la imprime.

| Opción | Qué es |
|---|---|
| `--project <name>` | El proyecto. Por defecto, `report.project` y, si no está, el nombre de la carpeta de la app. |
| `--all` | En `list`: las ejecuciones de todos los proyectos de la organización. |
| `--events` | En `list`: debajo de cada ejecución, qué casos pasaron pero dejaron de enviar un evento o tuvieron errores nuevos. |
| `--push-on <list>` | En `setup`: qué ejecuciones se suben solas, `case-run`, `evidence`, `ci` separadas por coma, o `none`. Por defecto, lo que ya tenga `report.push` y, si no hay nada, `evidence,ci`. |
| `--runs <n>` | En `list`, `history` y `flaky`: cuántas ejecuciones leer. |

### `lynkeus cloud`

```bash
lynkeus cloud [herramienta] [--args <json>]
```

Le pide al servicio de reportes (lynkeus.io) una de sus herramientas MCP, con la clave de reportes del proyecto (`LYNKEUS_REPORTS_KEY`, o si no `.lynkeus/reports.env`); la clave nunca se imprime.

Sin una herramienta, lista las que ofrece el servicio y los argumentos de cada una. Hoy son `pass_rate_trend`, `case_durations`, `flaky_trend`, `events_and_errors` y `usage`, más las que leen reportes (`list_runs`, `get_run`, `get_case`, `get_step`, `get_frame`, `case_history`, `flaky_cases`). Con una, la llama con `--args`, un objeto JSON, y muestra la respuesta en una línea. Si la herramienta devuelve una imagen, se guarda en `.lynkeus/cloud/` y se muestra la ruta.

Si la herramienta acepta `project` y los argumentos no lo traen, recibe `report.project` (o, si no está, el nombre de la carpeta de la app). Con `"project": ""` la consulta es sobre toda la organización. Una herramienta nueva del servicio aparece sin actualizar la CLI. Sale con 1 si el servicio rechaza la clave o la herramienta falla, y con 2 si los argumentos están mal o la herramienta no existe. Por MCP es la herramienta `cloud`.

### `lynkeus report html`

```bash
lynkeus report html <dir> [--embed] [--embed-film] [--project <name>]
```

Arma la página `report.html` de una ejecución con lo que hay en su directorio (`run.json` y `cases.jsonl`), sin servicio ni red. `case run --out` ya la deja hecha; este comando sirve para rehacerla, o para una ejecución de una versión anterior. Las capturas y la película quedan en archivos aparte, así que comparte la carpeta completa. En [Reportes](/es/guides/reports/) está qué muestra la página. Por MCP es la herramienta `report_html`.

| Argumento | Qué es |
|---|---|
| `dir` | El directorio que escribió `case run --out`. |

| Opción | Qué hace |
|---|---|
| `--embed` | Mete las capturas dentro de la página, tal como están guardadas. |
| `--embed-film` | Mete también la película. La página pesa mucho más. |
| `--project <name>` | El nombre de proyecto que muestra la página. Por defecto, el de la carpeta de la app. |

### `lynkeus report push`

```bash
lynkeus report push <dir> [--project <name>]
```

Sube una ejecución al servicio de reportes e imprime la dirección del reporte.

Sube lo que escribió `case run --out <dir>`: la ejecución, sus casos y cada captura y video que nombran. La dirección del servicio se lee de `LYNKEUS_REPORTS_URL`, y la clave de la organización, de `LYNKEUS_REPORTS_KEY` o de `.lynkeus/reports.env`. La dirección debe ser HTTPS (loopback se admite), la subida no sigue redirecciones y se rechaza todo enlace simbólico o duro de la carpeta que señale hacia afuera. Un video que el servicio no conserva para tu organización queda fuera, y el comando lo avisa con `not kept on this plan: …`.

| Argumento | Qué es |
|---|---|
| `dir` | El directorio que escribió `case run --out`. Si la corrida fue en varios destinos (`--on`), ahí hay una carpeta por destino: cada una se sube como un reporte aparte y sus líneas empiezan con el nombre de la carpeta. |

| Opción | Qué hace |
|---|---|
| `--project <name>` | El proyecto bajo el que se archiva. Por defecto, `report.project` y, si no, el nombre de la carpeta de la app. |

### `lynkeus report list`

```bash
lynkeus report list [--limit <n>] [--project <name>] [--all] [--events]
```

Lista los reportes del proyecto, del más nuevo al más viejo. Cada línea muestra cuándo corrió la ejecución, su proyecto y destino, cuántos casos pasaron, la dirección del reporte y cuántos casos que pasaron cambiaron los eventos que envían. Si el servicio no guarda la fecha de la corrida, la línea muestra cuándo se subió.

| Opción | Qué hace |
|---|---|
| `--limit <n>` | Cuántas ejecuciones. Por defecto `20`, como máximo `100`. |
| `--project <name>` | De qué proyecto. Por defecto, `report.project` y, si no, el nombre de la carpeta de la app. |
| `--all` | Las de todos los proyectos de la organización. |
| `--events` | Debajo de cada ejecución, los casos que pasaron pero dejaron de enviar un evento o tuvieron errores nuevos. |

### `lynkeus report plan`

```bash
lynkeus report plan [--upgrade] [--manage]
```

Muestra el plan de la organización, o imprime la dirección de la página donde se cambia. Qué incluye cada plan está en <https://lynkeus.io/pricing>.

| Opción | Qué hace |
|---|---|
| `--upgrade` | Imprime la dirección donde se cambia el plan. |
| `--manage` | Imprime la dirección donde se administra la suscripción: medio de pago, facturas y cancelación. |

### `lynkeus report flakes`

```bash
lynkeus report flakes [--project <name>] [--runs <n>]
```

Lista los casos que no siempre pasan al primer intento, según las últimas ejecuciones del proyecto. Depende del plan de tu organización.

Los ordena del menos confiable al más confiable. Cada línea muestra las ejecuciones recientes, de la más nueva a la más vieja (`✓` pasó, `↻` pasó al reintentar, `✗` falló), y el último reporte donde salió mal. Un caso que falló en sus últimas tres ejecuciones se marca como roto, no como intermitente.

| Opción | Qué hace |
|---|---|
| `--project <name>` | El proyecto. Por defecto, `report.project` o el nombre de la carpeta de la app. |
| `--runs <n>` | Cuántas de las últimas ejecuciones leer. Por defecto `30`. |

### `lynkeus report history`

```bash
lynkeus report history <case> [--project <name>] [--runs <n>]
```

Muestra cómo le fue a un caso en cada una de las últimas ejecuciones del proyecto, de la más nueva a la más vieja: el resultado, la duración, la rama y el commit desde los que se hizo la ejecución, y el reporte para abrir. Es lo que distingue un caso que falla de vez en cuando de uno que un commit rompió.

| Argumento | Qué es |
|---|---|
| `case` | El id del caso. |

| Opción | Qué hace |
|---|---|
| `--project <name>` | El proyecto. Por defecto, `report.project` o el nombre de la carpeta de la app. |
| `--runs <n>` | Cuántas de las últimas ejecuciones leer. Por defecto `50`. |

### `lynkeus relay`

```bash
lynkeus relay [--cloud <url>] [--backend <url>] [--prefix <path>] [--headers <list>] [--ttl <seconds>]
```

Permite que una app que corre lejos de tu máquina llegue a un backend que escucha solo en loopback. Crea una sesión corta en el servicio de reportes, abre hacia él una única conexión WebSocket saliente y reenvía al backend los pedidos de la app. Ningún puerto queda abierto a conexiones entrantes.

Necesita `LYNKEUS_REPORTS_KEY` (o `LYNKEUS_CLOUD_KEY`). Escribe por stderr `relay listening: <API_URL> (expires <hora>)`, donde `API_URL` es la dirección que tiene que usar la app. Después sigue en primer plano hasta que pulses Ctrl-C o venza la sesión, y entonces imprime `relay closed`.

Qué rutas llegan al backend y qué cabeceras se reenvían se configura. Sin opciones pasan todas las rutas y todas las cabeceras salvo las hop-by-hop; con `--prefix` limitas las rutas a las que empiezan con ese prefijo y con `--headers` reenvías solo las cabeceras que nombres.

| Opción | Por defecto | Qué hace |
|---|---|---|
| `--cloud <url>` | `LYNKEUS_REPORTS_URL`, o `https://lynkeus.io` | El servicio de relay. Fuera de loopback exige TLS. |
| `--backend <url>` | `http://127.0.0.1:3000` | El backend. Solo HTTP(S) sobre `localhost`, `127.0.0.1` o `::1`. |
| `--prefix <path>` | todas las rutas | Reenvía solo las rutas que empiezan con este prefijo. |
| `--headers <list>` | todas salvo las hop-by-hop | Cabeceras a reenviar, separadas por comas; las demás se descartan. |
| `--ttl <seconds>` | `900` | Vida de la sesión, como máximo `3600`. |

Termina con `2` si falta la clave y con `1` si no se puede crear la sesión, si el servicio no entrega el secreto del socket (es más viejo que la CLI) o si la conexión no se abre.

### `lynkeus login`

```bash
lynkeus login [--cloud <url>] [--no-browser]
```

Inicia tu sesión en lynkeus.io desde el navegador, para usar Lynkeus FastSim sin una API key en una organización que lo tiene habilitado. Abre la página de acceso del servicio, donde entras y eliges la organización (la sesión sirve solo para esa; para usar otra, vuelve a ejecutar `lynkeus login` y elígela), y un listener en `127.0.0.1` recibe la respuesta: una sola petición, en un puerto al azar, durante 15 minutos como máximo. El acceso usa PKCE, y la CLI se registra en el servicio en cada inicio de sesión. Con `--no-browser`, o si no se logra abrir un navegador, imprime la dirección para que la abras tú. La página del navegador responde recién cuando el código se canjea por los tokens: muestra con qué cuenta y en qué organización entraste, o explica por qué no se completó (elegiste Deny, la respuesta era de otro inicio de sesión o el servicio la rechazó) y cómo volver a intentarlo.

Guarda los tokens en `~/.config/lynkeus/credentials.json` (`XDG_CONFIG_HOME` cambia la carpeta), con permisos solo para ti y una entrada por dirección de servicio, así que pueden convivir varios. Imprime en qué servicio, con qué cuenta y en qué organización entraste, y dónde quedó el archivo; nunca los tokens. `lynkeus fastsim install` usa esa sesión cuando no hay `LYNKEUS_CLOUD_KEY` y la renueva antes de que venza. Sale con `1` si el acceso falla o se rechaza; si pulsas Deny, la terminal lo dice en una línea (`You chose Deny on lynkeus.io: not signed in. To try again: lynkeus login`) y cualquier otro error del servicio se muestra tal como lo envía. No es una herramienta de MCP: iniciar sesión en el navegador es un paso de una persona.

| Flag | Por defecto | Para qué |
|---|---|---|
| `--cloud <url>` | `https://lynkeus.io` | El servicio. Fuera de loopback tiene que ser HTTPS. `LYNKEUS_REPORTS_URL`, que dice adónde van los reportes, no lo cambia. |
| `--no-browser` | | Imprime la dirección de acceso en lugar de abrirla. |

### `lynkeus logout`

```bash
lynkeus logout [--cloud <url>]
```

Borra de esta máquina la sesión guardada de ese servicio. Los tokens siguen siendo válidos en el servicio hasta que vencen. No es una herramienta de MCP.

### `lynkeus fastsim install`

```bash
lynkeus fastsim install [--version <versión>] [--platform ios|android] [--variant <nombre>] [--line <línea>] [--cloud <url>] [--force] [--no-browser]
```

Instala [Lynkeus FastSim](/es/guides/fastsim/) para esta máquina y la plataforma de `--platform`. FastSim local no se activa por tu cuenta: Lynkeus lo habilita para organizaciones puntuales que lo piden a [admin@lynkeus.io](mailto:admin@lynkeus.io). El comando le pregunta a lynkeus.io qué puede instalar tu organización, baja el build, comprueba que esté íntegro y firmado por Lynkeus, y lo descomprime en `~/.cache/lynkeus/fastsim/` (`LYNKEUS_FASTSIM_DIR` cambia esa carpeta). Al terminar dice dónde quedó. Si esa versión ya está instalada, la deja como está; con `--force` la vuelve a bajar. Instala cada plataforma que pruebes por separado. Por MCP es la herramienta `fastsim_install`.

Usa `LYNKEUS_CLOUD_KEY` si está definida, con una API key de la organización que tenga permiso para FastSim, y si no la sesión que guardó [`lynkeus login`](#lynkeus-login). Si no hay ninguna de las dos y estás en una terminal, primero te hace iniciar sesión y después sigue. Un script, el CI o el servidor MCP nunca abren un navegador: terminan con `2` y piden la key, o que una persona ejecute `lynkeus login`. Con `--no-browser` se imprime la dirección de inicio de sesión en vez de abrirla.

Funciona en un Mac con Apple Silicon y en Linux (x64 o arm64). En Windows, ejecuta Lynkeus dentro de WSL2. Los Mac con Intel no están soportados.

| Flag | Por defecto | Para qué |
|---|---|---|
| `--version <versión>` | `latest` | La versión a instalar. |
| `--platform <ios\|android>` | `ios` | La plataforma de la app. |
| `--variant <nombre>` | el build de esta máquina | Un build por su nombre, en lugar del que corresponde a esta máquina, por ejemplo `linux-x64-android`. |
| `--line <línea>` | | Suma a esa versión la línea de host adicional que pide la versión de `react-native-worklets` de tu app. |
| `--cloud <url>` | el servicio donde iniciaste sesión; si no, `https://lynkeus.io` | El servicio. Fuera de loopback tiene que ser HTTPS. `LYNKEUS_REPORTS_URL` no lo cambia, y `LYNKEUS_REPORTS_KEY` solo se envía cuando apunta a este mismo servicio. |
| `--force` | | Baja y descomprime de nuevo. |
| `--no-browser` | | Imprime la dirección de inicio de sesión en lugar de abrirla. |

Sale con `2` si no hay ni una key ni una sesión, y con `1` si tu organización no tiene FastSim habilitado, si no hay build para esta máquina o si la descarga falla.

### `lynkeus fastsim grant`

```bash
lynkeus fastsim grant [--platform ios|android] [--variant <nombre>] [--print] [--cloud <url>] [--nonce <hex>]
```

Comprueba que esta máquina puede arrancar FastSim: cada vez que arranca, FastSim necesita el permiso de lynkeus.io, y [`lynkeus case run`](#lynkeus-case-run) lo pide por su cuenta con la misma key o sesión que `fastsim install`. Este comando sirve para comprobarlo a mano. El permiso queda atado al identificador de esta instalación. Con `--nonce <hex>` (32 caracteres hexadecimales) queda además atado a un solo arranque de host, que es como `fastsim-run` lo pide antes de cada host: ese permiso no se guarda en caché ni se reutiliza. En una terminal muestra un resumen sin el token; con `--print` o `--json` lo incluye, y también si la salida va a un pipe. Sale con `2` si no hay ni una key ni una sesión, y con `1` si el servicio lo rechaza o no responde. No es una herramienta de MCP. Los hosts se presentan en lynkeus.io mientras corren y se detienen con código de salida 5 si la licencia se revoca o vence, si desaparece la key o el asiento, o si el binario del host no es uno publicado por Lynkeus.

| Flag | Por defecto | Para qué |
|---|---|---|
| `--platform <ios\|android>` | `ios` | La plataforma de la app. |
| `--variant <nombre>` | el build de esta máquina | Un build por su nombre. |
| `--print` | no | Muestra el token también en una terminal. |
| `--cloud <url>` | el servicio donde iniciaste sesión; si no, `https://lynkeus.io` | El servicio. |
| `--nonce <hex>` | no | Ata el permiso a un solo arranque (32 caracteres hexadecimales); no se guarda en caché. |

### `lynkeus fastsim start`

```bash
lynkeus fastsim start [bundle] [--platform <ios|android>] [--kit <carpeta>] [--timeout <ms>]
```

Arranca Lynkeus FastSim con un bundle de tu app y le conecta la sesión, para recorrer la app antes de escribir un caso: desde ese momento [`screen`](#lynkeus-screen), [`press`](#lynkeus-press), `type`, `screenshot` y los demás comandos la manejan a ella, y cada respuesta empieza con `[FastSim iOS]` o `[FastSim Android]`. Está pensado para un cliente MCP (`fastsim_start`) o una [`lynkeus session`](#lynkeus-session). Una app que ya estaba conectada (la de un simulador, por ejemplo) sigue ahí, pero nadie la maneja hasta que FastSim se detiene. Espera hasta `--timeout` a que la app se conecte. Si no le das una carpeta, usa el último bundle de esa plataforma dentro de `.lynkeus`. Si la carpeta está vacía, o no hay ningún bundle (entonces usa `.lynkeus/fastsim-<plataforma>`), primero lo crea; si el bundle es más viejo que el código de la app, o no lleva los valores de `build.env` de `lynkeus.config.json`, lo vuelve a empaquetar, igual que [`lynkeus case run`](#lynkeus-case-run). Si eso falla, no arranca nada y la respuesta trae el comando que hay que ejecutar. La respuesta indica dónde queda el log (`<bundle>/hosts/<puerto>.err`).

| Opción | Por defecto | Qué hace |
|---|---|---|
| `--platform <ios\|android>` | la que diga el nombre de la carpeta; si no, la instalada | De qué plataforma es el bundle que se usa o se crea. |
| `--kit <carpeta>` | la instalación más reciente para la plataforma del bundle | La carpeta de Lynkeus FastSim que se usa. |
| `--timeout <ms>` | `60000` | Cuánto esperar a que la app se conecte. |
| `--window` | | Muestra la app en una ventana, para que una persona la mire y la use. Lynkeus FastSim solo tiene ventana en Mac. |
| `--no-backend` | | No levanta el backend declarado en `backend` aunque no responda. |

### `lynkeus steps`

```bash
lynkeus steps <pasos> [--fresh] [--pace <ms>]
```

Ejecuta pasos sobre la app conectada igual que lo haría un caso, pero sin caso. `pasos` es una lista en YAML. Cada elemento puede ser un comando de fixtures, un macro de `cases.macros` o un paso de la app. Se ejecutan en orden y la app queda como la dejan: no hay `teardown`, no se borra ningún mock, no se escribe nada y no se genera reporte.

Sirve cuando alguien pide ver la app en un estado, por ejemplo con la sesión iniciada de un usuario con saldo. Por MCP, después de `fastsim_start` con `window`, los pasos corren sobre esa app de FastSim:

```yaml
- create_user: { as: u }
- app.login: { as: u }
```

| Opción | Por defecto | Qué hace |
|---|---|---|
| `--fresh` | | Olvida los nombres que las llamadas anteriores dieron con `as`. Sin esta opción, un nombre dura toda la sesión. |
| `--pace <ms>` | ninguno | Espera ese tiempo después de cada paso de la app. |

Se detiene en el primer paso que falla, muestra la pantalla y termina con código 1. Si quieres algo que se pueda volver a ejecutar, escribe un caso.

### `lynkeus fastsim stop`

```bash
lynkeus fastsim stop
```

Detiene el host que arrancó [`lynkeus fastsim start`](#lynkeus-fastsim-start). El host también se detiene cuando termina la sesión o el servidor MCP.

## Host sin pantalla (`headless`)

El host sin pantalla ejecuta la app en Node, bajo jest, sin simulador. Habla el mismo protocolo que un dispositivo, así que todos los comandos de [Manejar la app](#manejar-la-app) funcionan igual. Lo específico de este host está en [Host sin pantalla](/es/platforms/headless/).

### `lynkeus headless start`

```bash
lynkeus headless start [--entry <file>] [-- <argumentos de jest>]
```

Aloja la app en Node (jest y React Native Testing Library) y espera a que se conecte un driver. Forma corta: `lynkeus headless`.

Necesita el token del proyecto: el que `lynkeus init` (o `headless init`) escribió en `.lynkeus/token`, o `LYNKEUS_TOKEN` en el entorno, que gana sobre el archivo. Sin ninguno de los dos se niega a arrancar. La dirección de la API de la app sale de la variable de entorno de la que la app la lee (Lynkeus detecta el nombre; `apiEnv` en `lynkeus.config.json` lo fija) y, si no está definida, de `apiUrl` en `lynkeus.config.json`. Si la app no lee ninguna, no se supone ninguna. Las variables de `build.env` también se definen, y pisan las del entorno, como en la compilación para dispositivos y en los paquetes de FastSim. El archivo del host vive en `.lynkeus/host/` y nunca se ejecuta en el jest de la app, y recupera los mocks de tests unitarios del setup de jest de la app, salvo que ese setup lea `LYNKEUS_HEADLESS`. `LYNKEUS_PORT` mueve juntos al host y a su driver. `LYNKEUS_HOST` indica dónde escucha el driver cuando el host no está en la misma máquina, por ejemplo un contenedor que se conecta hacia afuera. Lo que escribas después de `--` se le pasa a jest.

Cuando el host se cae, las últimas líneas dicen qué suele significar el error y cómo se arregla.

| Opción | Qué hace |
|---|---|
| `--entry <file>` | El archivo de entrada del host. Si no la das, se usa `entry` de la configuración; si tampoco está, la que haya dejado una versión anterior (`qa/headless.tsx` o `<cases.dir>/headless.tsx`) y, si no hay ninguna, `lynkeus.headless.tsx`. |

```bash
API_URL=http://127.0.0.1:3000/ npx lynkeus headless start
```

### `lynkeus headless init`

```bash
lynkeus headless init [--entry <file>] [--component <App.tsx>] [--api-env <NAME>] [--auto] [--force] [--no-install]
```

Escribe el archivo de entrada del host: los mocks por defecto y la entrada propia de tu app (`registerRootComponent` o `AppRegistry`). La barrera de red del host, no la entrada, mantiene a la app lejos de los hosts que no son locales. Si Yarn frena una versión preliminar de Lynkeus por su antigüedad mínima, la aprueba en `.yarnrc.yml` y vuelve a instalar, igual que [`init`](#lynkeus-init).

| Opción | Qué hace |
|---|---|
| `--entry <file>` | Dónde escribir la entrada. Por defecto, `entry` de la configuración; si no, la que ya exista de una versión anterior (`qa/headless.tsx` o `<cases.dir>/headless.tsx`) y, si no, `lynkeus.headless.tsx` en la raíz. |
| `--component <App.tsx>` | El archivo del componente `App`. Se encuentra solo a partir de la entrada de la app. |
| `--api-env <NAME>` | La variable de entorno de la que la app lee la dirección de su API. Por defecto, `apiEnv` de la configuración o la variable que lee el código de la app; si no hay ninguna, no se supone ninguna. |
| `--auto` | Además monta el agente como lo hace [`lynkeus init`](#lynkeus-init): agrega `auto()` al punto de entrada y, en una app de React Native, el plugin `lynkeus-agent/babel` a `babel.config.js`. |
| `--force` | Sobrescribe una entrada existente. |
| `--no-install` | No agrega `jest`, Testing Library ni `lynkeus-headless` al proyecto. Por defecto los instala. |

Si el proyecto todavía no tiene token, lo crea en `.lynkeus/token`, porque `headless start` no arranca sin uno.

### `lynkeus headless doctor`

```bash
lynkeus headless doctor [--entry <file>] [--fix] [--explain <text>]
```

Dice qué módulos nativos simula Lynkeus y cuáles nadie provee (reciben una respuesta vacía), y cómo dar a cada uno una respuesta real. Comprueba también que la versión de React Native Testing Library sea una que `lynkeus-headless` admite (12, 13 o 14).

| Opción | Qué hace |
|---|---|
| `--entry <file>` | El archivo de entrada del host. |
| `--fix` | Escribe en la entrada mocks vacíos para los módulos que faltan cubrir y agrega Lynkeus a las excepciones de `transformIgnorePatterns` en tu configuración de Jest. |
| `--explain <text>` | Convierte un error de jest en su causa habitual y su arreglo. |

```bash
lynkeus headless doctor --explain "TurboModuleRegistry.getEnforcing(...): 'RNDeviceInfo' could not be found"
```

## Modos

Cada invocación del CLI paga por arrancar un proceso y abrir una conexión, alrededor de 1,5 s. Para ejecutar muchos comandos seguidos hay dos modos que mantienen una sola conexión abierta.

### `lynkeus session`

Mantiene una conexión y lee comandos por la entrada estándar. Cada línea es un arreglo JSON de argumentos y cada respuesta es un objeto JSON en una línea. Así, un paso cuesta unos 50 ms.

```bash
printf '%s\n' '["press","#next-button"]' '["wait","Settings.Main"]' '["screen"]' | npx lynkeus session
```

Al conectarse imprime `{"ok":true,"out":"attached (…)"}`. Después, cada respuesta tiene una de estas dos formas:

```json
{ "ok": true, "out": "…", "json": { } }
{ "ok": false, "error": "…", "why": "…" }
```

`json` aparece cuando el comando tiene una salida estructurada, y `why` cuando hay un diagnóstico del fallo. La línea `["exit"]` termina la sesión.

No todos los comandos están disponibles dentro de una sesión. Quedan fuera los que no necesitan una app conectada o llevan un recorrido entero por su cuenta: `init`, `status`, `ci`, `flake`, `smoke`, `crawl`, `record`, `headless`, `fixtures`, `report`, `events`, `funnel`, `map build`, `map ci`, `map changes` y los de `case` salvo `case here`. Si pides uno de ellos, la respuesta es `<comando> is not available in a session`. `lynkeus help <comando>` dice, en su última línea, si el comando se puede usar en una sesión.

### `lynkeus mcp`

Sirve los comandos como herramientas MCP por la entrada y salida estándar, para que un agente de IA maneje la app. Por defecto ofrece los básicos. Para manejar y conocer la app: `screen`, `press`, `type`, `swipe`, `back`, `wait`, `why`, `call`, `mock`, `os deeplink`, `os notification`, `os appstate`, `os language`, `map show`, `map plan`, `smoke`, `crawl` y `record`. Para dejar todo listo: `init`, `setup`, `status`, `guide`, `headless init`, `headless doctor`, `fastsim install`, `fastsim start` y `fastsim stop`. Para los casos y sus resultados: `fixtures describe`, `fixtures check`, `case init`, `case new`, `case here`, `case coverage`, `case impact`, `case run`, `case status`, `case stop`, `evidence`, `reports`, `report html`, `cloud` y `ci setup`.

| Opción | Qué hace |
|---|---|
| `--full` | Sirve todos los comandos. Cuesta bastante más tokens por turno. |

La guía [Agentes de IA](/es/guides/ai-agents/) explica cómo conectarlo.

Cada herramienta recibe las opciones de su comando por nombre (`timeout`, `what`). También acepta los nombres con que se escriben en un paso de un caso: `timeoutMs` en lugar de `timeout` y, en las herramientas cuyo primer argumento es un objetivo (`wait`, `press`), `target` o `testId`. Así, `wait { target: "#pay", timeoutMs: 8000 }` funciona tal como se escribiría en el caso.

### `lynkeus help`

| Forma | Qué imprime |
|---|---|
| `lynkeus help` | El resumen de todos los comandos. Es lo mismo que ejecutar `lynkeus` sin argumentos o con `--help`. |
| `lynkeus help <comando>` | La ayuda de un comando, por ejemplo `lynkeus help case run`. |
| `lynkeus help --markdown` | La referencia completa en Markdown. |

### `lynkeus commands`

Imprime el nombre de cada comando, uno por línea. Es útil para scripts y para el autocompletado.

## Opciones globales

Cualquier comando acepta estas opciones.

| Opción | Qué hace |
|---|---|
| `--root <dir>` | La carpeta de la app. Por defecto, la carpeta actual. Allí se buscan `lynkeus.config.json` y `.lynkeus/`. |
| `--device <udid\|name>` | El UDID o el nombre del simulador, o el número de serie de `adb` de un dispositivo Android. |
| `--app <bundleId>` | El identificador de la app, para abrirla y para los comandos del simulador. |
| `--launch` | Vuelve a abrir la app antes de conectarse. Requiere `--app`. |
| `--attach-timeout <ms>` | Cuánto esperar a que la app se conecte. Por defecto `15000`. |
| `--json` | Salida legible por programas, cuando el comando la tiene. |
| `--help` | Muestra la ayuda. |

Casi todas tienen un equivalente en el entorno y otro en el archivo de configuración. Cuando el mismo valor aparece en más de un lugar, la opción de la línea de comandos gana sobre la variable de entorno, y la variable de entorno sobre el archivo.

| Opción | Variable de entorno | Clave en `lynkeus.config.json` |
|---|---|---|
| `--device` | `LYNKEUS_DEVICE` | `device` |
| `--app` | `LYNKEUS_APP_ID` | `app` |
| `--attach-timeout` | `LYNKEUS_ATTACH_TIMEOUT_MS` | `attachTimeout` |
| (no tiene) | `LYNKEUS_PORT` | `port` |

Las variables están descritas en [Variables de entorno](/es/reference/environment-variables/) y las claves en [Configuración](/es/reference/configuration/).
