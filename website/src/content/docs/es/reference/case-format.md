---
title: Formato de un caso
description: La estructura del archivo de un caso y todos los verbos que puede usar un paso, con sus parámetros.
---

Un **caso** es un archivo Markdown que describe un test de forma que una persona lo pueda leer de arriba abajo: qué tiene que existir, qué hace el usuario y qué debe ser cierto al final. Esta página es la referencia de ese formato. Si buscas un recorrido guiado, empieza por [Escribir casos](/es/guides/writing-cases/).

La referencia cubre el encabezado, las secciones, cada verbo que puede usar un paso, las condiciones `on:`, las referencias `{{…}}`, los macros y las interrupciones.

## La estructura del archivo

Un caso tiene dos partes: un encabezado en YAML entre dos líneas `---`, y un cuerpo, también en YAML, con tres secciones.

```md title="cases/points.md"
---
id: points
title: "Una usuaria que recibe puntos los ve en la primera pantalla"
description: >
  Qué demuestra este caso y por qué importa, en una o dos frases.
---
setup:
  # Lo que no empieza con `app.` es un fixture: lo responde tu servidor de fixtures.
  - create_user: { as: u, name: "Ana" }

steps:
  - app.see: { text: "Hola" }
  - give_points: { user: u, points: 25 }
  - app.see: { text: "25 puntos", timeoutMs: 10000 }
  - assert: { user: u, path: points, equals: 25 }

expected: |
  Los puntos en pantalla y los que guarda el backend son 25.
```

Si el archivo no empieza con el encabezado, el caso se rechaza con `no frontmatter (a case starts with --- and its id)`.

### El encabezado

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `id` | texto | el nombre del archivo sin `.md` | El identificador del caso. Es el que aparece en los reportes y el que recibe `lynkeus report history`. Si dos archivos tienen el mismo `id`, la corrida no arranca y nombra los dos archivos: con un mismo nombre no habría forma de saber de cuál es cada resultado, reintento, historial o captura. |
| `title` | texto | ninguno | Una frase que dice qué demuestra el caso. |
| `description` | texto | ninguno | Qué prueba el caso, en un párrafo. Aparece arriba de los pasos en el reporte. |
| `why` | texto | ninguno | Qué se rompe para la gente si falla. Aparece en el reporte. Desde 0.5.0. |
| `given` | texto | ninguno | Qué es cierto cuando empieza: quién es el usuario, qué está instalado. Aparece en el reporte. Desde 0.5.0. |
| `ticket` | texto | ninguno | El ticket que cubre. Aparece en el reporte. Desde 0.5.0. |
| `knownBug` | objeto | ninguno | `{ reason, fails }`: el motivo por el que el caso falla hoy, cuando es un error de la app que todavía no se corrigió, y en qué paso. Ver [Errores conocidos](#errores-conocidos). |
| `matrix` | objeto | ninguno | Ejecuta el caso una vez por cada combinación de valores. Ver [Matrices](#matrices). |
| `exclusive` | booleano | `false` | Con `true`, `case run --jobs` lo ejecuta sin ningún otro caso al mismo tiempo: espera a que terminen los que están en curso y no empieza ninguno hasta que termina. Para un caso que cambia algo que comparten todos, como un flag global. Su preparación nunca se hace por adelantado. |
| `launch` | objeto | el de la corrida | Un reloj propio para el caso, cuando lo que muestra la app depende de la hora. Con `{ time: "12:00" }` el reloj de la app arranca a esa hora en la fecha del día en que corre el caso; la hora es UTC salvo que termine con un desfase (`"09:30-03:00"`). Con `{ epoch: "2026-03-01T09:00:00Z" }` arranca en ese instante exacto, fecha incluida. Los demás casos siguen con el reloj de la corrida (`launch.epoch`, `--epoch`). Más detalles en [El reloj de un caso](#el-reloj-de-un-caso). |
| `targets` | lista de textos | `cases.targets` | Dónde tiene que pasar este caso; reemplaza la lista del proyecto solo para él. Por ejemplo `[ios, android]` para un caso que usa algo que solo tiene un dispositivo. Acepta los mismos nombres que `cases.targets`, y lo leen `case run --on targets` y `lynkeus ci`. También lo respeta una corrida sobre un solo host (`--host`, o un `--host-command` que levanta hosts headless o de FastSim, con `--jobs` o sin él): si el caso no incluye ese host, se salta y lo avisa. |

### Errores conocidos

A veces el caso está bien y la que está mal es la app. Para no borrarlo ni tener todas las corridas en rojo hasta que alguien lo arregle, anota en el encabezado el motivo (`reason`) y el lugar donde falla (`fails`):

```yaml
---
id: transfer-total
knownBug:
  reason: "el total no incluye la comisión, #123"
  fails: "Total $12"
---
```

En `fails` va el paso tal como lo muestra la corrida, una parte de él o una parte del mensaje de error.

El caso se sigue ejecutando, una sola vez por corrida, y lo que pasa depende del resultado:

| Resultado | Qué hace la corrida |
|---|---|
| Falla donde dice `fails` | Lo muestra aparte con `🐞` y guarda su evidencia. No afecta el código de salida. |
| Pasa | Falla y pide quitar `knownBug`: el error ya no está y el caso tiene que volver a proteger ese comportamiento. |
| Falla en otro lado | Cuenta como cualquier otra falla y avisa que no es el error conocido, para que la marca no tape un problema nuevo. También ocurre si se rompe algo de `setup`, si el host se cierra, si el comando de fixtures no responde o si no hay una app conectada. |

Si solo se escribe el motivo, el caso cuenta como fallido y la corrida muestra la línea que hay que poner. Sin motivo, se rechaza antes de empezar, también con `--dry-run`. Para leerlo desde otra herramienta, `cases.jsonl` conserva el `result` real junto con `knownBug`, y `run.json` los cuenta en `totals.knownBugs`, fuera de `totals.failed`.

### El reloj de un caso

El `epoch` de una corrida vale para todos sus casos, y el backend lleva su propia hora. Cuando un caso depende de la hora del día, por ejemplo una opción de retiro que la app esconde mientras un proveedor de pagos hace su mantenimiento nocturno, puede fijar un reloj solo para él:

```yaml
---
id: withdraw-to-bank
launch: { time: "12:00" }
---
```

- `time` se escribe `"HH:MM"` o `"HH:MM:SS"`. Es hora UTC, a menos que lleve un desfase al final (`"12:00Z"`, `"09:30-03:00"`). La fecha no cambia: es la del día en que empieza el caso en ese desfase, así que el reloj de la app nunca se aleja más de un día del backend. Escríbela entre comillas, porque algunos lectores de YAML convierten `12:00` sin comillas en un número de minutos; si pasa, la corrida lo avisa.
- `epoch` es un instante, igual que el de `--epoch`. También mueve la fecha, y un backend que revisa fechas (el vencimiento de un token, la validez de una cotización) puede rechazar lo que mande la app.
- El caso solo elige su reloj. La semilla, el idioma y la zona horaria son de toda la corrida. Si `launch` trae otra clave, o una hora o un instante que no se entiende, la corrida se detiene antes de empezar y dice qué escribir.

Dónde se aplica:

| Dónde corre | Qué pasa con el reloj del caso |
|---|---|
| Lynkeus FastSim | El host del caso arranca con ese reloj, y cada `app.relaunch` vuelve a arrancar ahí. |
| Headless con un host por caso (`--host-command`, `--fresh-hosts`) | Igual que en FastSim. |
| Headless con un host compartido (`--host`, `--keep-hosts`) | Antes del reinicio que monta la app para el caso, el host cambia el reloj con el que arranca, y lo devuelve al de la corrida para el siguiente caso que no tenga uno propio. Un host headless anterior a esta opción deja el reloj como estaba, y el caso lo avisa. |
| Un `--host-command` propio del proyecto | Lo recibe en `LYNKEUS_EPOCH` y en `{epoch}`, como recibe `--epoch`; el comando decide qué hacer con él. |
| Simulador, emulador o teléfono | No se aplica: el dispositivo tiene su propio reloj y Lynkeus no lo mueve. El caso corre con la hora del dispositivo y su resultado depende de ella; debajo de su línea aparece una advertencia de que el reloj no se aplicó (también con `brief`). Si la hora importa en un dispositivo, simula con un mock la respuesta que depende de ella. |

En el registro de la corrida, cada caso con reloj propio dice en qué instante arrancó su app.

### Las secciones

| Sección | Qué contiene |
|---|---|
| `setup` | Los pasos que preparan el estado antes de que empiece lo que se quiere probar. |
| `teardown` | Los pasos que devuelven lo que el caso cambió fuera de la app, por ejemplo una cara registrada en un Simulator compartido. Corren después de `steps`, hayan pasado, fallado o quedado omitidos. Un paso que falla aquí no cambia el resultado ni cuenta entre los pasos del caso, pero el resultado lo nombra como advertencia (`warnings` en `cases.jsonl`, una línea con ⚠ en la respuesta). Con `--on` esa línea aparece debajo del caso en cada target, también con `brief`, porque lo que no se deshizo afecta a los casos que vienen después. Una ejecución cortada por un timeout no llega a ellos. |
| `steps` | Los pasos del test. |
| `expected` | Un texto libre que dice qué demuestra el caso. Es para quien lo lee; no se ejecuta. |

`setup` y `steps` son listas de pasos y aceptan los mismos verbos. La diferencia está en lo que pasa cuando algo falla: un paso de `setup` que falla detiene el caso siempre, incluso con `--continue`, porque los pasos siguientes no tendrían sobre qué apoyarse.

Si la ejecución levanta un host por caso (FastSim, o el host headless sin `--keep-hosts`), la app arranca recién cuando terminaron los primeros pasos del `setup` que no la necesitan: fixtures, `exec` y `assert`, hasta el primer paso `app.`, la primera macro o el primer bloque `on:`. Así, una app que consulta el backend al arrancar (flags, la sesión) ya encuentra lo que el `setup` cambió, sin `app.relaunch`. El resto del `setup` corre con la app levantada. En un Simulator, un emulador o un teléfono la app ya está corriendo antes del caso: ahí, si la app tiene que leer lo que preparó el `setup`, el caso sigue empezando con `app.relaunch`.

### Secciones numeradas

Un comentario de `steps` cuyo texto empieza con un número abre una sección: `# 3 Un PIN equivocado`, o `# 2b …`. Cada paso que viene después, hasta el próximo comentario así, pertenece a ella. Los demás comentarios son notas y no abren nada.

```yaml
steps:
  # 1 El PIN correcto entra
  - app.type: { text: "1234", target: "#pin-input" }
  - app.see: { route: Home.Main }

  # 2 Un PIN equivocado
  - app.type: { text: "0000", target: "#pin-input" }
  - app.see: { text: "PIN incorrecto" }
```

Una sección no cambia lo que hace ningún paso; sirve para leer y para informar. En la ejecución guardada con `--out`, cada paso de `steps` lleva `heading` (`2 Un PIN equivocado`), y el reporte agrupa los pasos de un caso largo por sección. Los eventos `step` de `progress.ndjson` y la línea de estado de `case run` la nombran. Un paso anterior al primer comentario numerado, y todos los de `setup`, no tienen `heading`. Un bloque `on:`/`do:` cuenta como tantos pasos como contiene, todos de la misma sección.

Conviene numerar las secciones como numera `expected` lo que debe ser cierto, para que quien lee pueda casar una cosa con la otra.

### Cómo se escribe un paso

Cada paso es una sola clave: el **verbo**, seguido de su valor. Un verbo sin valor se puede escribir solo.

```yaml
steps:
  - app.back                                   # un verbo sin valor
  - app.press: "#next-button"                  # un valor simple
  - app.type: { text: "Ana", target: "#name" } # un valor con parámetros
```

Un elemento de la lista con más de una clave se rechaza con `must be one step, as verb: value`.

Hay cuatro familias de verbos:

| Verbo | Qué hace |
|---|---|
| `app.<algo>` | Maneja la app o comprueba algo en ella. |
| `assert` | Lee el backend y comprueba un valor. |
| `exec` | Ejecuta un comando de shell. |
| cualquier otro nombre | Es un **fixture**: Lynkeus se lo envía al comando declarado en `cases.fixtures`. |

`case run` revisa todos los casos que le pasaste antes de armar el bundle o levantar un host, igual que `--dry-run`. Si alguno tiene un paso que no puede correr (un verbo que Lynkeus no tiene, una clave que el paso no lee, una condición `on:` desconocida, o un alias como `{{v.name}}` o `user: v` que ningún paso del caso crea con `as:`), no corre ninguno: contesta en menos de un segundo con cada problema de cada caso en su propia línea. Antes, cada uno de esos errores aparecía recién a mitad de una corrida, de a uno.

```text
✗ nothing run: 2 problem(s) found before starting any host; fix them and run again
  cases/pago.md (pago) step 4 app.wait target: #listo, brillo: true: wait has no brillo
  cases/pago.md (pago) app.see text: {{v.name}} reads alias 'v', which no step creates: add `as: v` to the step that creates it
```


## Objetivos

Muchos verbos reciben un **objetivo**: el elemento sobre el que actúan. Se escribe de cuatro formas.

| Forma | Qué encuentra |
|---|---|
| `"#next-button"` | El elemento con ese `testID`. |
| `Continuar` o `'"Continuar"'` | Un control cuya etiqueta es ese texto y, si no hay, uno que lo contenga. Un párrafo solo coincide por texto exacto. |
| `12` | El elemento con ese índice en el listado de la pantalla. |
| `"100,200"` | Un punto de la ventana. |
| `"#row[2]"` | La tercera coincidencia, contando desde 0. |

En YAML, `#` empieza un comentario, así que un objetivo por `testID` va siempre entre comillas.

Las comillas de YAML no llegan a lynkeus: `"Continuar"` y `Continuar` son el mismo valor. Un texto con **comillas propias**, dentro de las del YAML, es otra cosa: `'"Continuar"'` es siempre el texto que está adentro, y nunca una ruta, un índice ni un `testID`. Hacen falta en dos situaciones:

- En `app.wait` y `app.see`, una palabra suelta con mayúscula inicial, como `Next`, se lee como una ruta. `'"Next"'` es el texto, y también lo es lo que va en la clave `text`: `app.wait: { text: Next }` espera ese texto, nunca una ruta. Si la espera falla, la app no tiene ninguna ruta con ese nombre que lynkeus conozca y la palabra (o una muy parecida) está en pantalla, el error lo dice y propone las comillas. `lynkeus why Next` avisa lo mismo.
- Un texto hecho solo de dígitos, como `12`, se lee como un índice. `'"12"'` es el texto.

Todo verbo que recibe `target` recibe también `testId` en su lugar, con el identificador sin `#`: `{ testId: pay-button }` equivale a `{ target: "#pay-button" }`.

:::note[Desde 0.3.0]
Las comillas propias y `testId` en lugar de `target` llegan con la versión 0.3.0. Antes, las comillas quedaban dentro del texto buscado y no coincidían con nada, y un paso con `testId` se rechazaba con `press has no testId`.
:::

Cuando hay varias coincidencias, dos parámetros eligen entre ellas:

| Parámetro | Qué hace |
|---|---|
| `within` | Otro objetivo. Elige la coincidencia más cercana a él: el botón "me gusta" que va con un mensaje determinado. |
| `nth` | El número de coincidencia, contando desde 0: primero las que dicen el texto completo y después las que solo lo contienen. |

## Verbos que manejan la app

### `app.press`

Pulsa un control. Antes de pulsar espera a que el control esté en pantalla, habilitado, sin nada encima y quieto.

```yaml
- app.press: "#pay-button"
- app.press: { target: "#like-button", within: '"hola de Ana"' }
- app.press: { target: "#skip-promo", optional: true }
- app.press: { testId: pay-button }
- app.press: { text: "Continuar" }
- app.press: { x: 370, y: 437 }
```

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `target` | objetivo | obligatorio, salvo que des `testId`, `text` o `x` e `y` | Lo que se pulsa. |
| `x`, `y` | número (puntos) | ninguno | En lugar de `target`: un punto de la ventana. Equivale a `target: "370,437"`, y también se acepta `target: { x: 370, y: 437 }`. Si das decimales, se redondean al punto entero más cercano. |
| `testId` | texto | ninguno | En lugar de `target`: el `testID` del control, sin `#`. |
| `text` | texto | ninguno | En lugar de `target`: el texto del control. Si además das `target` o `testId`, busca ese texto dentro de ese objetivo, como hace `within`: `{ target: "#card-0", text: "Pagar" }` pulsa el botón Pagar de la primera tarjeta. |
| `within` | objetivo | ninguno | Elige la coincidencia más cercana a este objetivo. |
| `nth` | número | ninguno | Elige la coincidencia número `nth`, desde 0: primero las que dicen el texto completo y después las que solo lo contienen. |
| `contains` | booleano | `false` | Con un objetivo de texto: pulsa el primer elemento cuyo texto lo contenga, con la misma regla que `contains` en `app.see`. Sirve, por ejemplo, para pulsar con `"60"` un botón que dice `+$60`. Espera a que aparezca hasta `timeoutMs` (5 s si no se indica) y lo pulsa por su texto completo. `within` acota dónde buscar. Con `testId`, busca un pedazo del `testID`: `{ testId: "-account-0", contains: true }` pulsa `savings-account-0-item`. Un texto nunca se compara con un `testID`, y si las palabras solo aparecen en uno, el error te lo indica. |
| `scroll` | booleano | ninguno | Si no lo indicas, un objetivo que no está en el listado o queda fuera de la ventana se busca desplazando la página, igual que en `app.see`. Con `scroll: true`, un `optional` también baja por la página a buscarlo antes de omitir el paso. Con `scroll: false` solo se pulsa lo que ya está a la vista, sin desplazarse. |
| `optional` | booleano | `false` | Pulsa solo si el control está en pantalla. Si no está, el paso queda como omitido y el caso sigue. Si el control existe pero se está moviendo (un botón dentro de un carrusel que avanza solo), espera a que se quede quieto, igual que un toque normal: hasta el `timeoutMs` del paso o 3 s. Si al final se omite porque nunca se quedó quieto, la corrida lo avisa. Si el control no está en el árbol de la app, el paso lo da por ausente en un segundo, aunque la pantalla siga cambiando, y la corrida avisa que se omitió por ausente. Si no está, se omite en 1,5 s como mucho; si un `app.wait` anterior ya aclaró en qué pantalla quedó la app, `timeoutMs: 200` lo resuelve antes. |
| `hold` | número (ms) | `50` | Cuánto se mantiene el dedo. Unos 600 ms son una pulsación larga. |
| `timeoutMs` | número (ms) | `3000` | Cuánto esperar a que el control quede habilitado y libre, lo nombres por `#testId`, por texto o por índice. Si el paso lo indica, también es el límite para esperar a que aparezca en el listado y para desplazarse a buscarlo. |
| `js` | booleano | `false` | Llama a `onPress` directamente, sin sintetizar un toque. |
| `covered` | booleano | `false` | Pulsa el control aunque algo lo tape. El toque le llega a lo que está encima. |

Si el objetivo no aparece en el listado, `app.press` espera un momento y después se desplaza por la página para buscarlo. Lo mismo si está en el listado pero fuera de la ventana. Hay una excepción: si el objetivo es más alto que la pantalla (una tarjeta ampliada más allá de los bordes), desplazarse nunca lo deja entero a la vista; mientras su centro esté en pantalla, el paso lo pulsa ahí mismo.

Un carrusel o un paginador horizontal (`pagingEnabled`, un `ViewPager`) también se recorre solo en FastSim y en dispositivos. Si el control está en otra página, el paso primero revisa la página actual hasta abajo, porque varias pestañas suelen repetir el mismo botón. Si no lo encuentra, arrastra el paginador de a una página hacia el lado donde está el control, hasta 10 páginas, y lo pulsa en cuanto entra en la ventana. Cuando el paginador no se mueve con el dedo (solo cambia con un botón), el paso falla con `on another page of a pager` y da las coordenadas para arrastrarlo a mano. En el host headless el control se pulsa donde está, sin mover el paginador.

Si el control sigue tapado cuando se acaba la espera, el paso falla en vez de pulsar. El toque le llegaría a lo que está encima, y antes el paso pasaba sin haber pulsado nada. El error dice qué lo tapa, por ejemplo `#logout is covered by #promo-sheet at 0,400 390×444`. Cierra eso primero (púlsalo o usa `app.back`), o agrega `covered: true` si de verdad quieres tocar ahí.

Lo mismo pasa si el control sigue deshabilitado al terminar la espera: tocarlo no haría nada, así que el paso falla con un mensaje como `"Continue" stayed disabled for 3.0 s: a touch on it does nothing, and nothing would be pressed`. Lo habitual es que falte un paso previo que lo habilite (completar el formulario, aceptar los términos); si la app solo tarda, sube el `timeoutMs`. Con `optional`, el paso se omite y la corrida deja una advertencia. La excepción es lo que está dentro de otro control que sí responde, como un campo de solo lectura (`editable={false}`) o una etiqueta con `disabled` en algo que abre un selector: se pulsa igual que antes, porque el toque le llega a ese control. Para comprobar que un botón está apagado no hace falta pulsarlo: usa `app.see` con `enabled: false`. Antes de 0.7.7, un toque por texto o por índice no esperaba a que el control se habilitara y pasaba aunque no pulsara nada.

Un punto en coordenadas (`app.press: "390,450"`) se pulsa tal cual: no se busca, no se desplaza la página ni se espera a que nada lo destape, aunque lo cubra algo (el fondo de un menú lateral, por ejemplo). Si un paso tarda más de 3 s en encontrar su objetivo, pase o no, el caso lo anota entre sus advertencias con el tiempo que tardó.

Sin `target`, `testId`, `text` ni `x` e `y`, el paso falla con `app.press needs a target`, y `--dry-run` ya lo marca antes de correr. Antes de la 0.7.7, `{ x, y }` pasaba el `--dry-run` y recién fallaba así al correr el caso.

Si la pantalla tiene peticiones en curso, el toque espera hasta 1,5 s a que terminen. Cuando llega la respuesta la pantalla se vuelve a dibujar, y un toque que cae justo en ese momento puede dar en un control que se está reemplazando y no hacer nada. Si una pantalla sigue cargando pasado ese tiempo (porque consulta el servidor todo el rato, por ejemplo), en ese caso ya no se la vuelve a esperar. Y si el toque igual cayó mientras cargaba y después no pasó nada (ni pantalla nueva, ni petición nueva, ni un texto distinto), las advertencias del caso lo dicen, y si falla el paso siguiente, el error empieza por ese toque. Fuera de ese caso, si la app no reacciona en absoluto a un toque (en el segundo siguiente no vuelve a dibujar nada ni manda ninguna petición), también queda una advertencia, del estilo `app.press #withdraw changed nothing: …`. Suele pasar cuando el toque llega en medio de una transición o cuando el control todavía no hace nada. El paso no falla, porque hay toques cuyo efecto es solo nativo (una vibración, el menú de compartir) y tampoco dibujan nada; pero si falla el paso siguiente, el error empieza por ese toque.

Aun así, un toque puede perderse en una pantalla que no deja de redibujarse (un saldo que se actualiza solo, una recarga al volver a la pantalla). Si el `app.wait` de una ruta que sigue a un toque se agota, y desde ese toque la app no fue a ninguna pantalla ni mandó otra petición que un `GET`, Lynkeus aprieta el mismo objetivo una vez más y vuelve a esperar. Si así llega a la ruta, el caso pasa con una advertencia que nombra el toque perdido. Si no, el error dice que el toque no cambió nada. Lo mismo vale cuando el paso siguiente espera una petición que el toque nunca mandó (`app.wait: { request }`), espera un objetivo, o es otro toque cuyo objetivo nunca apareció, como el botón de una hoja. En estos dos últimos casos, además, el objetivo del primer toque tiene que seguir en pantalla y descubierto: si algo se abrió encima, el toque no se perdió. Lo mejor es esperar a que esa pantalla se calme antes de tocar (`app.idle`, o `app.wait` por su último elemento).

### `app.type`

Escribe en un campo.

```yaml
- app.type: { text: "ana@example.com", target: "#email-input", submit: true }
```

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `text` | texto | obligatorio | Lo que se escribe. |
| `target` | objetivo | el campo con foco | El campo que se toca antes de escribir. También como `testId`. |
| `within`, `nth` | | | Eligen entre varias coincidencias, como en `app.press`. |
| `timeoutMs` | número (ms) | `5000` | Con `target`: cuánto puede tardar el campo en llegar a la pantalla antes de que se lo toque. |
| `clear` | booleano | `false` | Vacía el campo primero. |
| `paste` | booleano | `false` | Inserta todo el texto de una vez, en lugar de tecla por tecla. |
| `submit` | booleano | `false` | Termina con la tecla de retorno. |

Sin `paste`, las teclas se envían de a una, con una pequeña pausa entre ellas, para que los formateadores del campo se comporten como con un teclado real.

`timeoutMs` existe para el campo que se monta un momento después que su pantalla, como el de un código de verificación. El paso espera a que el campo esté y recién entonces lo toca y escribe.

Puede pasar que el campo ya esté en el árbol pero todavía no reciba toques (aparece como `~inert`): por ejemplo, el campo del código en una pantalla que sigue entrando con su animación. En ese caso el paso espera, dentro de `timeoutMs`, a que el campo acepte el toque o tenga el foco, igual que `app.press` espera a su objetivo. En un Simulator, un emulador, un teléfono o FastSim, lo que se escribe solo llega al campo con foco. Por eso, si el campo sigue inerte y nunca recibe el foco, el paso falla al agotarse la espera con `#code-input stayed inert (a view over it takes no touches) for 5 s and never took the focus`. Antes de la 0.7.7 escribía enseguida y fallaba con `No focused text input`. Hay campos que la app deja a propósito debajo de otras vistas, como el de un código de un solo uso tapado por sus casillas: si ese campo ya tiene el foco, se escribe sin esperar. El host headless escribe en un campo así aunque no tenga el foco.

El objetivo tiene que ser un campo de texto o contener uno. Un teclado numérico que la app dibuja con botones, como el de un PIN o un monto, no es un campo: `app.type` falla, dice qué encontró y no escribe nada. En ese caso se aprieta cada tecla (`app.press: "1"`, después `"2"`, …).

Si no hay `target`, lo escrito va al campo que tiene el foco. Cuando ninguno lo tiene (por ejemplo, porque un intento fallido se lo quitó) y nada cambia en la pantalla, el paso falla con `nothing was typed: no field had the focus`. Antes pasaba y el campo quedaba igual. Lo mismo vale para un campo que la app dibuja debajo de otra vista (aparece como `~inert`): el paso no lo toca, así que primero hay que apretar lo que está encima.

Cuando el teclado del sistema queda abierto, tapa lo que está debajo del campo, y un paso que busca ahí falla con `the software keyboard is up … and is over it`. Se cierra con `app.call: { command: dismissKeyboard }` o tocando algo fuera del campo, antes del paso que mira esa zona.

### `app.swipe`

Arrastra el dedo.

```yaml
- app.swipe: { direction: up }
- app.swipe: { direction: left, target: "#carousel", distance: 200 }
- app.swipe: { from: "200,600", to: "200,200" }
```

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `direction` | `up`, `down`, `left`, `right` | ninguno | Hacia dónde se mueve el dedo. Con `up` aparece lo que está más abajo. |
| `target` | objetivo | toda la ventana | El elemento sobre el que se arrastra: un deslizador, una hoja inferior. También como `testId`. |
| `distance` | número (puntos) | el 60 % de la ventana en esa dirección | Cuánto se mueve el dedo, si hay `target`. |
| `from`, `to` | `"x,y"` u objetivo | ninguno | Los dos extremos del arrastre, en lugar de una dirección. Si das un objetivo, vale su centro. |
| `durationMs` | número (ms) | `250` | Cuánto dura el arrastre. |
| `optional` | booleano | `false` | Pensado para un aviso que a veces está y a veces no: si el `target` no aparece en 3 s, el paso se salta y el caso sigue. Sin `target` se rechaza. |

`app.swipe` no recibe `timeoutMs`: con esa clave el paso falla con `swipe has no timeoutMs`. La espera es automática cuando hay un objetivo: hasta 5 s para que aparezca y reciba toques, hasta 3 s para que se quede quieto y hasta 1 s para que nada lo tape. Así, un control deslizante dentro de una hoja que todavía se está abriendo se arrastra recién cuando llegó a su lugar.

Puede pasar que la hoja se mueva justo durante el gesto. Si se desplazó en sentido perpendicular al arrastre y la app no reaccionó (no dibujó nada, no envió ninguna petición y sigue en la misma pantalla), Lynkeus repite el gesto una única vez y deja una advertencia.

En un dispositivo, después de un `app.swipe` el caso espera a que la pantalla deje de moverse. Un paginador sigue en movimiento después de que el dedo se levanta, y se tragaría un arrastre enviado durante esa inercia.

Si después del arrastre la pantalla queda idéntica (ningún elemento se movió, ningún texto cambió y, en FastSim, la app no volvió a dibujar nada), el paso pasa pero deja una advertencia que la respuesta muestra aunque el caso pase. Pasa en un dispositivo y en Lynkeus FastSim; en headless no, porque ahí nada se desplaza. Casi siempre significa que el dedo cayó sobre algo que no responde a ese gesto: un slider cuya perilla está en otro lado, un paginador que ya está en su última página. Con [`app.dump: { points: true }`](#appdump) ves el centro de cada elemento y puedes arrastrar con `from` y `to`.

### `app.wait`

Espera. Según el valor, espera un tiempo fijo, una ruta, un elemento o una petición.

```yaml
- app.wait: 800                                  # milisegundos
- app.wait: Settings.Main                        # una ruta
- app.wait: "#row-25"                            # un objetivo
- app.wait: '"Next"'                             # un texto, no la ruta Next
- app.wait: { target: "#row-25", scroll: true }  # desplazando hasta verlo
- app.wait: { target: "#spinner", gone: true }   # hasta que se vaya
- app.wait: { target: "#submit", enabled: true } # hasta que esté y habilitado
- app.wait: { anyOf: ["#welcome", { text: "Try again" }] }  # lo que aparezca primero
- app.wait: { request: "POST /v1/orders", status: 201 }
```

Si el objetivo es un control (un botón, un campo, un interruptor), además de estar en pantalla tiene que recibir toques, igual que para `app.press`. Si está debajo de una vista que no los recibe, como la página de un paginador que todavía no terminó de entrar, el paso sigue esperando. `scroll` no lo resuelve: hay apps que dejan un botón sin recibir toques hasta que el paginador llega a la última página, y en ese caso hay que llevarlo hasta ahí antes, con un `app.swipe` por página. Si la espera se agota, el error lo explica.

Con una ruta o un objetivo:

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `target` | ruta u objetivo | obligatorio | Lo que se espera, como texto (`"#buy"`, `"Perpetuals"`). Un elemento también como `testId`. Si le pasas un objeto, se toman sus claves como si fueran del paso: `target: { text: "Perpetuals" }` equivale a `text: "Perpetuals"`. Solo un objeto con otras claves se rechaza, y el error dice qué texto escribir. |
| `contains` | booleano | `false` | Espera una parte de un texto o de un testID, como `contains` en `app.see`: `{ text: "CONFIRMAR", contains: true }` se cumple con un botón que dice "CONFIRMAR PAGO". Espera hasta `timeoutMs` y solo se desplaza con `scroll: true`. Con `gone: true` espera a que no quede ninguno. |
| `within`, `nth` | | | Eligen entre varias coincidencias. Con `within: "#testId"`, el elemento tiene que ser ese o estar adentro: si aparece en otra parte de la pantalla, el paso falla. |
| `scroll` | booleano | `false` | Desplaza la lista más cercana hasta que el objetivo esté en la ventana y nada lo tape (una barra de pestañas, un encabezado). Si está tapado, lo saca de abajo con un desplazamiento corto, para que no se salga de la ventana por el otro lado. El gesto va derecho hacia arriba o hacia abajo y no arranca encima de un carrusel. Si el objetivo está en otra página de un paginador (pestañas que se pasan de lado, un carrusel), primero se recorre la página actual y después se arrastra el paginador de a una página hacia el objetivo, hasta 10 veces; si así no aparece, el paso falla y avisa que hay que abrir esa página primero. |
| `gone` | booleano | `false` | Espera a que deje de estar en pantalla. Con una ruta, alcanza con que ya no sea la pantalla de adelante ni el navegador que la contiene: si quedó debajo de otra en una pila, ya se fue. |
| `enabled` | booleano | `false` | Espera a que el objetivo esté presente, habilitado y recibiendo toques, como el botón de un formulario que depende de sus campos. |
| `anyOf` | lista de objetivos | | Basta con que aparezca uno de ellos, y entonces `target` sobra. Cada elemento es un texto (`"#welcome"`, `'"Try again"'`) o un objetivo escrito como lo acepta un `app.wait` o un `app.see` de un solo objetivo: `{ testId }`, `{ text }` o `{ testId, text }` (ese testID diciendo ese texto, útil para elegir una fila de una lista por lo que dice). Puede llevar `nth`, contado desde 0, `contains: true` para buscar parte de un texto o de un testID, `within`, y `enabled` o `value` para revisar su estado. El `enabled` del paso vale para cada elemento que no diga el suyo. Si la lista tiene solo `{ testId }` y `{ text }` simples, espera el propio agente; si tiene cualquier otro elemento, Lynkeus revisa uno por uno, en orden, como `app.see` revisa un objetivo y sin desplazarse, hasta que alguno se cumple o se acaba `timeoutMs`. Si se acaba, el error dice qué le faltó a cada uno. Una lista así no se combina con `scroll`. Una palabra con mayúscula inicial que la app tiene como ruta es esa ruta (`anyOf: [SignIn, Welcome]`); si no la tiene, es un texto. Un nombre con punto, como `Welcome.Main`, siempre es una ruta. La pantalla que se ve en ese momento ya cuenta como ruta conocida, aunque todavía no haya mapa de rutas porque nadie corrió `crawl`. Un texto alcanza con que esté dentro de la etiqueta, igual que en `app.press`. Si el que apareció coincidió solo en parte (`"Google"` contra un botón "Link Google"), el caso pasa con una advertencia que muestra la etiqueta completa. Para no depender de eso, escribe la etiqueta entera o un testID. No se combina con `gone`. |
| `timeoutMs` | número (ms) | `10000` | Cuánto esperar antes de fallar, medido con el reloj real. En Lynkeus FastSim el reloj de la app se adelanta mientras anima o duerme, y antes una espera de 15 s podía vencer a los pocos cientos de milisegundos; ya no. |

En un simulador o emulador, después de que aparece la ruta el paso espera a que la pantalla termine de entrar. La transición nativa no pasa por React, así que no hay render que la muestre: el paso termina cuando la app lleva medio segundo sin renderizar. Si la pantalla sigue renderizando sin moverse (un saldo que va subiendo, por ejemplo), alcanza con que todos los elementos sigan en el mismo lugar durante ese medio segundo y no haya nada cargando. Nunca espera más de 8 s.

Con una petición:

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `request` | texto | obligatorio | `MÉTODO /ruta`. Una ruta sola coincide con cualquier método. La ruta se compara con el final de la URL, sin importar una barra final: `GET /api/items` coincide con una llamada a `/api/items/`. Si le agregas `?` con parámetros, la consulta de la petición tiene que incluirlos todos, en cualquier orden y aunque traiga otros: `GET /api/rates?to=USD` sirve para `/api/rates?from=ARS&to=USD`. Con `to=*` vale cualquier valor, y un `*` dentro de un valor reemplaza cualquier texto (`window=7d*`). Un `**` en la consulta no pide nada aparte de los parámetros que nombraste. Admite comodines (ver abajo). |
| `status` | número, clase o `any` | cualquier `2xx` | El estado HTTP esperado. Con `4xx` (o `"4**"`) sirve cualquiera de esa clase. Con `any` alcanza con que responda, sea lo que sea. |
| `timeoutMs` | número (ms) | `10000` | Cuánto esperar antes de fallar. Si al vencer hay una petición que coincide y ya salió pero todavía no tiene respuesta, la espera sigue hasta que llegue. Si la app sigue ocupada con el paso anterior, le da hasta 3 s para quedarse quieta y mandarla: con la máquina cargada pasa seguido. |

Cuando la ruta lleva algo que cambia en cada corrida, como un id, usa comodines. `*` reemplaza un tramo de la ruta, o parte de uno, y `**` cualquier cantidad de tramos: `GET /v1/orders/*/status` sirve para `/v1/orders/8812/status`, y `GET /v1/**/receipt` para cualquier recibo bajo `/v1/`. Si la ruta empieza con `^`, se lee como expresión regular sobre la ruta completa, igual que en `app.mock`. También puedes escribir la línea entera como una sola expresión, con el método adelante: en `^GET .+/cards$`, `GET` es el método y lo que sigue es la expresión de la ruta. Para aceptar varios métodos, sepáralos con `|` entre paréntesis: `^(PUT|POST|PATCH) .+/cards/.+/pin` coincide con cualquiera de los tres. `app.see` con `request` funciona igual.

Si la espera vence, el error explica por qué no encontró nada. Cuando la petición sí llegó, pero antes del paso desde el que se cuenta, lo dice: `GET /v1/cards answered 200 before the action before this step began`. Suele pasar con una pantalla que carga sus datos al abrirse: espera lo que esos datos muestran, o pon `app.requests: mark` antes del paso que la abre. Cuando ninguna petición de la app coincide con lo escrito, el error lista las más parecidas que sí hizo, para que una ruta mal tipeada se vea enseguida. Ojo con el `*` suelto: no pasa de un segmento de la ruta, así que `POST /api/loans*` no abarca `POST /api/loans/12/accept`. Si alguna petición hubiera coincidido usando `**`, el error lo dice antes que nada y propone el patrón: `` `*` stays in one path segment: POST /api/loans** matches POST /api/loans/12/accept``.

Una petición solo cuenta si empezó después de que comenzara el paso de acción anterior. La sección [Qué peticiones cuentan](#qué-peticiones-cuentan) lo explica.

### `app.see`

Comprueba lo que la app muestra o hizo. Es la aserción principal de un caso. Todo lo que nombres tiene que cumplirse a la vez.

```yaml
- app.see: "#pay-button"
- app.see: { text: "25 puntos", timeoutMs: 10000 }
- app.see: { target: "#balance", text: "25" }
- app.see: { route: Checkout.Confirm, request: "GET /v1/cart" }
- app.see: { target: "#error-banner", absent: true }
- app.see: { target: "Free shipping on orders", contains: true }
```

Las mayúsculas y minúsculas nunca importan, ni los espacios al principio o al final. Un objetivo de texto tiene que ser el texto completo de un elemento (la etiqueta de un control también vale si solo lo contiene). Para encontrar una frase dentro de un párrafo más largo, agregá `contains: true`. `text` sin objetivo ya busca dentro de cualquier texto.

Un número cuenta como texto siempre que el paso lo pida: `text: "33"`, o un objetivo con `contains: true`, buscan las palabras "33" en `app.press`, `app.see` y `app.wait` por igual. Solo un número suelto como paso completo, por ejemplo `app.press: 2`, elige un elemento por su índice.

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `target` | objetivo | ninguno | Un elemento que tiene que estar en pantalla. También como `testId`. |
| `contains` | booleano | `false` | Con un objetivo de texto: alcanza con que el texto de un elemento lo contenga. Respeta `within`, y `nth` cuenta entre esos elementos. Con `testId`: alcanza con que el `testID` lo contenga. Un texto no se busca en los `testID`. |
| `within`, `nth` | | | Eligen entre varias coincidencias. Con `within: "#testId"`, el elemento tiene que ser ese o estar adentro: si aparece en otra parte de la pantalla, el paso falla. |
| `text` | texto | ninguno | Solo: algún elemento presentado contiene ese texto. Con `target`: el texto del elemento, o el de un elemento que tiene dentro, lo contiene. |
| `route` | texto | ninguno | La ruta actual es esta. |
| `request` | texto | ninguno | La app hizo esa petición, con el formato `MÉTODO /ruta`, y recibió respuesta. Una petición con estado 0 (el host no tiene red, la conexión se rechazó o se cortó) hace fallar el paso, y el error lo explica. |
| `status` | número | cualquier respuesta | Con `request`: la petición respondió con ese estado. `status: 0` comprueba justamente una petición que no tuvo respuesta. |
| `answered` | booleano | `true` | Con `request`: con `false` alcanza con que la petición se haya enviado, tenga respuesta o no. |
| `event` | texto | ninguno | La app envió un evento de analítica con ese nombre. |
| `props` | objeto | ninguno | Con `event`: el evento lleva estas propiedades con estos valores. Sin `event` el paso falla, porque `props` es de un evento de analítica y no dice nada de un control. |
| `enabled` | booleano | ninguno | Con `target` o `testId`: `false` comprueba que el control está y está deshabilitado; `true`, que está habilitado. |
| `above`, `below` | `"#testId"` o texto | ninguno | Comprueba el orden en pantalla: el elemento queda por encima (`above`) o por debajo (`below`) del que nombras. Para ver que una lista muestra primero lo último: `{ text: "Café de hoy", above: "Alquiler" }`. Los dos deben verse a la vez. |
| `layer` | booleano o texto | ninguno | `true`: hay una capa abierta sobre la pantalla (un modal, una hoja). `false`: no hay ninguna. Un texto: hay una capa abierta cuyo `testID` lo contiene. |
| `value` | texto | ninguno | Lo que tiene escrito un campo de texto. Con `target`: ese campo o el campo que tiene dentro. Solo: algún campo de la pantalla. Compara el valor entero; con `contains: true` alcanza con una parte. Solo lee campos de texto: la prop `value` de otro componente, como un código QR, no se ve. En el host sin pantalla el campo muestra lo que dice su prop `value`, así que en un campo no controlado puede no aparecer lo que se tecleó. |
| `scroll` | booleano | `true` | En un dispositivo o FastSim: con `false` no se desplaza para buscarlo, y el centro del elemento ya tiene que estar dentro de la ventana. |
| `browser` | texto | ninguno | Solo en Lynkeus FastSim: desde que empezó el caso, la app abrió un navegador dentro de la app (SFSafariViewController, una sesión de autenticación, expo-web-browser) en una URL que contiene este texto, por ejemplo `auth.example.com/login`. FastSim no dibuja el navegador: escribe `fastsim: browser opened <url>` en el log del host, y el paso lee eso. En otros destinos el paso queda como no soportado, porque en un dispositivo el navegador se ve en pantalla y en las capturas. Lo compruebe o no el caso, los navegadores que se abrieron aparecen al terminar, y si el caso falla el diagnóstico los menciona. Si se inicia sesión en ese navegador, la URL de vuelta sale de `nativeMocks` (`ASWebAuthenticationSession.callbackURL`, ver [la configuración](/es/reference/configuration/#la-vuelta-del-inicio-de-sesión-en-un-navegador-dentro-de-la-app)). |
| `absent` | booleano | `false` | Invierte la comprobación: pasa cuando lo nombrado **no** se cumple. Ojo con `text`: alcanza con que un texto más largo contenga esas palabras para que el paso falle. `{ text: "Tarjeta", absent: true }` falla si queda en pantalla "Tarjeta virtual", y el error dice qué texto las contiene. Para comprobar que se fue un elemento concreto, búscalo por `testId`. |
| `timeoutMs` | número (ms) | `3000` | Cuánto esperar a que se cumpla. Si el paso lo indica, se respeta tal cual, también con `absent`: con `timeoutMs: 150` el paso se rinde a los 150 ms. Si no lo indica y el tiempo se acaba mientras la app dice estar ocupada, sigue esperando hasta 12 segundos en total. También se acepta `timeout`, como se llama la opción del comando. |

Dos comportamientos que conviene conocer:

- Mientras la app tiene peticiones en curso, `app.see` sigue esperando más allá de `timeoutMs`, hasta un tope de 12 segundos. Una pantalla que todavía está cargando no es una pantalla equivocada.
- En un dispositivo, si el objetivo no está en pantalla, `app.see` lo busca antes de fallar: espera un momento por si está llegando, se desplaza por si está más abajo y vuelve a esperar por si un carrusel está por mostrarlo. Recién entonces corre el plazo del paso. Si hay una hoja inferior o un modal abierto, primero le da hasta 3 segundos al contenido para cargar, y solo desliza desde un punto de la hoja, nunca desde el fondo que la rodea: soltar el dedo ahí la cerraría. Dentro de la hoja nunca sube más de lo que bajó, porque si el scroll de la hoja pasa de su borde superior la hoja se cierra. Si aun así la búsqueda cierra la hoja o cambia de pantalla, el paso se detiene ahí y el fallo muestra la pantalla como estaba antes de buscar. Por eso un paso puede pasar aunque la captura anterior no mostrara el objetivo: si lo que quieres comprobar es que una acción lo puso a la vista (cambiar de pestaña, elegir un elemento), agrega `scroll: false`. Headless calcula la pantalla solo de forma aproximada y no se desplaza: ahí, un paso con `scroll: false` sobre algo que su cálculo deja fuera de la ventana queda como no soportado.
- Ahí no cuenta lo que una persona no puede ver: un elemento tapado por una vista que la app no lista (un encabezado, una vista nativa) o uno que queda debajo de una barra de pestañas (dos o más botones iguales, uno al lado del otro, a lo ancho del borde inferior). `app.see` se desplaza para destaparlo y falla si no puede. Con `absent` solo se mira si la app lo lista.
- Distinto es el caso de un elemento que tiene encima un control que la app sí lista, por ejemplo un pressable transparente sobre una tarjeta. Se sigue viendo, así que el paso pasa. Eso sí, las advertencias del caso dicen qué lo tapa (`"Pay" is seen but covered by #card-overlay at 0,250 400×200: a press on it reaches that instead`), porque un toque ahí caería en ese control.
- Una clave que el paso no lee es un error, tanto al correr como en `--dry-run`. Antes, `app.see: { testId: continue-button, disabled: true }` pasaba con el botón activo o inactivo; ahora falla con `app.see has no disabled`. Lo mismo `props` (o `sdk`) sin `event`: `app.see: { testId: continue-button, props: { disabled: true } }` antes no comprobaba nada. El estado de un control se mira con `enabled`, por ejemplo `app.see: { testId: continue-button, enabled: false }`, y `app.wait: { target: "#continue-button", enabled: true }` espera a que el control esté, esté activo y reciba toques. `app.event` hace lo mismo con lo que no sea `name`, `props`, `sdk`, `absent` o `timeoutMs`.
- Para buscar, el paso desliza por una franja de la ventana donde ni el comienzo ni el final del gesto caen sobre un control o una lista que se mueve de costado, así el arrastre no se toma como un toque sobre una tarjeta. Si aun así la búsqueda saca a la app de la pantalla (otra ruta, o se cerró la hoja en la que buscaba), el paso falla ahí mismo y dice adónde fue. El mensaje empieza por `scroll: false`, para que siga a la vista aunque el resumen corte la línea: ``scrolling to look for it left Services.Apps (`scroll: false` keeps the step on it: the step then reads only what is in view, or scroll inside it with app.swipe first); now on TV.Main, so the search stopped there``. `app.press` se detiene igual.
- Si varios elementos comparten un `testID` (las filas de una lista, por ejemplo), un paso con `text` lee el que se ve en pantalla y dice ese texto: `{ testId: row, text: "Beta" }` encuentra la segunda fila sin necesidad de `nth`. Si ninguno lo dice, el error muestra qué dice cada uno: `(2 elements carry testID row and none in view says it; they say "Alpha", "Beta")`. Cuando no hay texto para distinguirlos (solo `enabled` o `value`), el paso lee el primero que se ve; se saltea el que quedó fuera de la ventana o tapado por otra vista, y el caso lo advierte. Para leer otro, agrega `nth`.
- La búsqueda con desplazamiento se rinde tras dos deslizamientos seguidos que no mueven nada. Así, una pantalla que no se desplaza, o en la que solo cambia un contador o un carrusel que avanza solo, no recibe decenas de deslizamientos antes de que el paso falle.

### `app.dump`

Muestra la pantalla tal como está en ese paso y el caso sigue. Sirve mientras escribes un caso: ves qué hay a mitad de un flujo sin tener que hacerlo fallar ahí.

```yaml
- app.press: "#deposit-button"
- app.dump
- app.dump: { points: true }   # agrega el centro de cada elemento como @x,y
- app.dump: { verbose: true }  # si hay más de 120 elementos, la respuesta los muestra todos
- app.dump: { all: true }      # suma lo que está oculto, como la pantalla de atrás
```

La respuesta de la corrida muestra cada `app.dump` debajo del caso, haya pasado o fallado (con `--on` y `brief`, en cambio, cada caso deja una sola línea que nombra los pasos con `app.dump` y el archivo donde quedó el listado, dentro de la carpeta de `--out` o en `.lynkeus/dumps/`): el listado completo de la pantalla, igual que el de un fallo con `--verbose` (la ruta, las capas abiertas, cada elemento con su testID, su texto y su estado), y después las peticiones que hizo la app desde el `app.dump` anterior o desde que empezó el caso. Si en FastSim una de ellas iba a un servidor fuera de esta máquina, dice `never sent`: nunca salió. Aunque no uses `brief`, el listado también queda en un archivo de esa carpeta y la respuesta dice cuál: si la terminal o el cliente MCP recorta una respuesta larga, ahí está completo. Antes de mirar espera un instante a que la app se quede quieta, y nunca se desplaza: no puede cerrar una hoja ni cambiar de pantalla, cosa que sí puede pasar con la búsqueda de `app.see`. No acepta otras claves. No comprueba nada, así que sácalo cuando el caso esté listo.

Antes, la única forma de ver esa pantalla era un `app.see` de un texto inexistente (`"__dump__"`): una corrida fallida y una búsqueda con desplazamiento cada vez.

### `app.nav`

Salta directamente a una ruta. Es un atajo para llegar adonde empieza el caso, no una acción de usuario.

```yaml
- app.nav: Settings.Main
- app.nav: { route: Checkout.Confirm, params: { id: "abc" } }
```

Después de saltar, espera a que la app esté en esa ruta y a que se aquiete.

Para una pantalla que vive dentro de un navegador anidado alcanza con su nombre: `app.nav: ProductList`. React Navigation no llega a una pantalla de un navegador que todavía no está montado, así que Lynkeus entra por los padres (aquí, `Shop`). Los saca del camino en el que una ejecución vio esa pantalla por última vez o, si no la vio nunca, del grafo de rutas (`lynkeus map build`). Si no tiene ninguna de las dos fuentes, el agente avisa qué navegador falta en lugar de agotar el tiempo.

También se puede nombrar la pantalla anidada a mano, con `params: { screen: ProductList }` sobre la ruta del navegador. En ese caso el paso espera a esa pantalla, la más interna, y no al navegador. Si lo que se nombra es el navegador mismo (`app.nav: Shop`), basta con que la pantalla enfocada quede adentro.

### `app.back`

Cierra lo que esté abierto encima (un menú, un panel, un modal) y, si no hay nada, vuelve a la pantalla anterior. Un panel se cierra tocando al costado: si con eso no se cierra, queda abierto y se vuelve atrás la pantalla. No lleva valor.

### `app.call`

Ejecuta un comando que la app registró con `qa.register`. La [API del agente](/es/reference/agent-api/) explica cómo registrarlos.

```yaml
- app.call: { command: reset }
- app.call: { command: setFlag, params: { name: new-checkout, on: true } }
- app.call: { command: stores, params: { name: session }, as: s, expect: { loggedIn: true } }
```

| Parámetro | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `command` | texto | obligatorio | El nombre del comando. |
| `params` | cualquiera | ninguno | Lo que recibe el comando. |
| `as` | texto | ninguno | Guarda la respuesta bajo ese alias, para leerla después con `{{alias.campo}}`. |
| `expect` | objeto | ninguno | Comprueba campos de la respuesta: cada clave es una ruta con puntos y cada valor lo que debe valer. `null` exige que el campo no exista. |
| `timeoutMs` | número (ms) | `3000` | Con `expect`: cuánto seguir reintentando hasta que la respuesta coincida. |

La app registra sus comandos mientras arranca. Si el paso llega en los 5 segundos que siguen a que la app se conectó (después de abrirla o de relanzarla) y el comando todavía no existe, lo vuelve a pedir hasta que aparezca. Pasado ese tiempo, o en un bundle de release que nunca lo registra, el paso falla sin esperar y lista los comandos que la app sí registró, así que un nombre mal escrito o un comando que se borró no puede dar por buena una ejecución. Si un comando existe solo en una plataforma, ponlo en un bloque `on:` con `has:<comando>`.

Antes del primer paso, Lynkeus busca las llamadas a `qa.register` en los archivos versionados de la app y, al ejecutar, también mira los comandos que la app anunció al conectarse. Si el caso llama a un comando que nadie registra, falla ahí mismo, tanto al ejecutar como con `--dry-run`, con `the app registers no command X (its source registers a, b, …)`. Cuando la app arma el nombre en tiempo de ejecución (`qa.register(nombre, …)` dentro de un bucle), el código no alcanza para saberlo y esta revisión no se hace.

La excepción es un comando propio de Lynkeus llamado con `app.call` (`clock`, `netmock`, `record`, `screenshot` y similares) en un host que no lo tiene: ahí queda `unsupported`.

`stores` pertenece al agente y la app no lo registra. Si no le pasas `params: { name }`, solo devuelve los nombres de los stores que la app expone con `qa.observe(nombre, store)`, por ejemplo `{ stores: [session, cart] }`. Un `expect` sobre campos de un store sin decir cuál nunca podría cumplirse, así que ese paso falla tanto al ejecutar como con `--dry-run`, y el mensaje explica cómo nombrar el store. Si al ejecutar el `expect` de `stores` no coincide, el error también lista qué stores observa la app.

### `app.relaunch`

Vuelve a abrir la app. No lleva valor. Lo que la app guardó (MMKV, AsyncStorage, el keychain) sobrevive, como en un dispositivo; solo un host que se arranca de nuevo empieza sin nada: uno headless (`--host-command` sin `--keep-hosts`), o una versión de Lynkeus FastSim que no conserva el almacenamiento (en ese caso avisa que lo que se compruebe sobre datos guardados después del relanzamiento no prueba nada).

```yaml
- app.relaunch
```

| Dónde corre | Qué hace |
|---|---|
| Simulator o emulador | Cierra la app y la abre de nuevo (`simctl launch --terminate-running-process`, o `am force-stop` y el launcher) y espera a que se conecte. Necesita `app` en `lynkeus.config.json`. |
| Un host que la corrida arrancó para el caso (`--host-command`, `host_command`) | Detiene el host y lo arranca otra vez, igual que arrancó el del caso. |
| Un host headless que la corrida mantiene entre casos (`--host`, `--on headless`, `--keep-hosts`) | Vuelve a montar la app en el mismo proceso, conservando lo que guardó: borra el resto del estado nativo simulado, no ejecuta el comando `reset` de la app y deja lo que la app tiene a nivel de módulo. Tarda unos 100 ms, contra los 2 o 3 s de levantar un host nuevo. Si el host no puede hacer el reset, lo arranca de nuevo. |
| Otro host (headless) | Monta la app desde cero conservando lo que guardó y borrando el resto del estado nativo simulado del host. Un host que no puede hacerlo responde `unsupported`. |

Los mocks del caso se mantienen. Cuando el relanzamiento arranca un proceso nuevo (un Simulator o emulador, un host arrancado otra vez), el runner los vuelve a poner apenas la app se conecta; una regla con `times` vuelve a contar desde cero. Si es un host que la corrida arranca de nuevo (FastSim o headless), el host ya los recibe al arrancar y responden también la primera petición de la app. En un Simulator o emulador, en cambio, una petición que la app haga al arrancar puede llegar antes que ellos. Los `nativeMocks` de la configuración también se mandan de nuevo.

En un Simulator o emulador, un caso también relanza la app por su cuenta antes del primer paso si algo que la app no dibujó la tapa: el aviso de iOS para guardar la contraseña que dejó el caso anterior al iniciar sesión, un pedido de permisos, una alerta abierta. El resultado del caso lo cuenta en una advertencia, y avisa si la vista volvió a aparecer después del relanzamiento: en ese caso la muestra el propio arranque y el caso tiene que responderla.

Un aviso que dibuja otro proceso (el "¿Abrir en …?" de iOS, algunos pedidos de permisos) no se puede leer ni tocar, y deja la app inactiva aunque su pantalla siga respondiendo. Si un caso encuentra la app inactiva la primera vez que lee o toca la pantalla, falla y lo dice, en lugar de aprobar algo que nadie ve; si termina inactiva, queda una advertencia. `setup` también lo avisa.

### `app.notification`

Hay pantallas a las que solo se llega tocando una notificación: un premio, una respuesta, una promoción que manda el backend. Este paso le entrega a la app lo mismo que recibiría con ese toque, con la forma que arma el código nativo de cada librería de notificaciones. A dónde ir lo decide el handler de la propia app.

```yaml
- app.notification: { title: "Ganaste $5", data: { action: "cash_reward", amount: "5" } }
- app.wait: Cash.SuccessReward
```

- `data`: las claves propias del payload, las que mira el handler de la app. React Native Firebase recibe cada valor como texto, igual que lo transporta FCM.
- `title` y `body`: el texto de la notificación.
- `url`: un enlace que trae la notificación. La app lo recibe como cuando el sistema le pasa un enlace (el evento `url` de Linking); con `cold`, es la URL con la que arranca.
- `id`: si falta, Lynkeus inventa uno.
- `cold: true`: el toque abre la app desde cero.

Funciona con `@react-native-firebase/messaging`, `expo-notifications`, `@notifee/react-native` y `@react-native-community/push-notification-ios`.

Sin `cold`, la app ya está corriendo y el agente dispara el evento de apertura de cada librería que tenga a alguien escuchando (`onNotificationOpenedApp`, `addNotificationResponseReceivedListener`, `onForegroundEvent` con `EventType.PRESS`, o el evento `localNotification` en iOS). Anda en cualquier destino. El paso responde qué librerías lo oyeron y falla si no lo oyó ninguna; suele pasar cuando la app todavía no se suscribió porque eso ocurre después de iniciar sesión. Si el caso había mandado la app al fondo con `app.appstate`, primero la trae al frente.

Con `cold: true`, el host guarda la notificación para el próximo arranque, la app vuelve a arrancar como con `app.relaunch` y la llamada de cada librería que pregunta por la notificación inicial (`getInitialNotification`, `getLastNotificationResponse`) la devuelve una sola vez. Eso corre en headless y en Lynkeus FastSim. En un Simulator, un emulador o un teléfono queda `unsupported`: el sistema abre una app desde una notificación solo cuando alguien toca una que entregó de verdad.

Fuera de un caso, `lynkeus os notification` hace lo mismo. No hay que confundirlo con `lynkeus os push`, que muestra una notificación en un Simulator y no abre nada.

### `app.run`

Ejecuta un flow de Lynkeus desde la carpeta de flows (`cases.flows`).

```yaml
- app.run: login.json
- app.run: { flow: login.json, vars: { phone: "1155550123" } }
```

Si falla un paso del flow, el error del caso lo nombra igual que a un paso de macro, con la macro que lo llamó delante: `in app.passcode step 1/2 app.run {…}, in keypad.json step 3/3 waitFor {…}: …`. Así sabes qué paso del flow se rompió sin abrirlo.

El paso `{ "launch": { "clean": true } }` de un flow ejecuta el `reset` de la app y la vuelve a abrir. En un host de FastSim la reabre el propio host, así que no hace falta `appId` (si lo pones, se ignora). En el host headless el reset ya es el arranque limpio. Solo en un simulador, un emulador o un teléfono se abre la app por su identificador: el del paso, el del flow, `--app` o el que mandó el agente.

### `app.requests`

```yaml
- app.requests: mark
```

Marca un punto en la lista de peticiones de la app. A partir de ahí, los pasos que buscan una petición (`app.see` o `app.wait` con `request`) cuentan todo lo que la app pidió desde la marca, hasta que uno de ellos encuentra la suya.

### `app.event` y `app.events`

Comprueban lo que la app envió a su analítica con `qa.event`. La guía [Eventos de analítica](/es/guides/analytics-events/) muestra cómo instrumentar la app.

```yaml
- app.events: clear
- app.press: "#signup-button"
- app.event: signup_started
- app.event: { name: signup_started, props: { source: "home" } }
- app.event: { name: signup_failed, absent: true }
```

| Verbo | Valor | Qué hace |
|---|---|---|
| `app.events` | `clear` | Vacía el búfer de eventos de la app. |
| `app.event` | el nombre, o `{ name, props?, absent?, timeoutMs? }` | Comprueba que la app envió ese evento. Con `props`, que lleva esas propiedades. |

### Cualquier otro comando de Lynkeus

Un paso `app.<comando>` que no es ninguno de los anteriores ejecuta el comando del CLI con ese nombre. Los del grupo `os` se escriben sin el prefijo: `app.deeplink`, `app.appstate`, `app.network`, `app.clock`, `app.biometrics`, `app.scan`, `app.gallery`. También `app.mock`, `app.idle`, `app.launch` y los demás de la [referencia del CLI](/es/reference/cli/).

```yaml
- app.deeplink: "myapp://pay/abc"
- app.appstate: background
- app.mock: { route: "GET /api/orders", status: 500 }
- app.clock: { now: "2027-01-01T00:00:00Z" }
- app.clock: { advance: 5000, settle: true }
- app.mock: clear
```

El valor se convierte en los argumentos del comando así:

- Un valor simple es el primer argumento. Si coincide con el nombre de un interruptor del comando, lo activa: `app.mock: clear` equivale a `lynkeus mock --clear`.
- En un objeto, las claves que coinciden con el nombre de un argumento van en su lugar y las demás son opciones. `true` activa un interruptor.
- El primer argumento también se puede llamar `target`, `request`, `route`, `url`, `state` o `text`, aunque el comando lo llame de otro modo.

Algunas opciones tienen un nombre alternativo, más claro dentro de un caso:

| En el caso | Opción del comando |
|---|---|
| `within` | `--in` |
| `timeoutMs` | `--timeout` |
| `holdMs` | `--hold` |
| `delayMs` | `--delay` |
| `durationMs` | `--duration` |
| `advanceMs` | `--advance` |

#### `app.mock`: respuestas simuladas y respuestas perdidas

`app.mock` responde una petición antes de que llegue a la red. La ruta se escribe `MÉTODO /ruta`; sin método coincide con cualquiera, y se compara por contenido (con `^` al principio, como expresión regular).

`app.mock` responde peticiones HTTP, las que la app manda con `fetch` o `XMLHttpRequest`. Un WebSocket no es una de ellas, así que una regla para el endpoint de un socket (el `/cable` de Action Cable, la URL de Socket.IO o de una suscripción GraphQL) nunca coincide. En un dispositivo y en FastSim el socket llega a su servidor; el host headless deja todos los sockets en silencio, abiertos y sin mensajes. Si una regla no coincide nunca y la app depende de un cliente de WebSocket, la advertencia lo dice.

Para los mensajes que llegan por un WebSocket, en lugar de `route` se usa `socket`, con una parte de su URL, y si hace falta `message`, con una parte del texto del mensaje. Los dos aceptan una expresión regular si empiezan con `^`. El caso típico es un usuario simulado que el siguiente aviso del servidor vuelve a pisar:

```yaml
- app.mock: { route: "GET /api/user", patch: { plan: "free" } }
- app.mock: { socket: "/cable", message: "user_updated", drop: true }
```

- `drop: true` descarta los mensajes: la app nunca los recibe.
- `hold: true` los retiene hasta `app.mock: { release: true }`, y entonces llegan en orden.
- `patch` y `remove` cambian el JSON del mensaje. Si el mensaje no es un objeto JSON, llega como vino.

`times` limita a cuántos mensajes se aplica la regla. Lynkeus no toca lo que la app envía ni inventa mensajes: si necesitas que llegue uno, tiene que mandarlo el backend. Después de `app.relaunch` las reglas se vuelven a poner cuando la app se conecta, así que los primeros mensajes de un socket que se abre al arrancar pueden llegar antes. Si una regla no se aplicó a ningún mensaje, el resultado lo dice, junto con cuántos llegaron por ese socket.

Con `patch` la petición sí llega al servidor, y Lynkeus mezcla ese objeto con el JSON que respondió antes de que la app lo lea. Sirve para cambiar un campo de una respuesta real sin escribirla entera:

```yaml
- app.mock: { route: "GET /api/user", patch: { can_serve: "no" } }
```

Los objetos se combinan clave por clave, así que un campo anidado se alcanza anidando; cualquier otro valor, incluidas las listas y `null`, reemplaza al que había. Si solo quieres sumar o sacar elementos de una lista, escribe en su lugar `{ $add: [...] }` o `{ $remove: [...] }`: con `patch: { items: { $add: [{ id: "x1" }] } }` llegan los del servidor y uno más. El estado y los encabezados quedan como los mandó el servidor. `patch` no se combina con `status`, `body`, `delay`, `lost`, `hold` ni `release`. Lo aplica el agente dentro de la app, en un dispositivo, en FastSim o en el host headless, y por eso pide `lynkeus-agent` 0.7.7 o posterior. Las peticiones que cambió quedan marcadas `patched`. Si un patch coincidió pero no cambió nada (la respuesta no era un objeto JSON, o la había contestado un mock), el caso lo avisa al final con el motivo. Ese aviso, y el de un patch que nunca coincidió, aparecen debajo de la línea del caso en `case run --on`; el segundo también figura entre los motivos de una falla.

Un `null` en el patch deja el campo en `null`, no lo saca. Para quitar campos de la respuesta, nómbralos en `remove` como rutas con puntos; un elemento de una lista se nombra por su índice. Funciona con o sin `patch` y se aplica después de combinar:

```yaml
- app.mock: { route: "GET /api/session", remove: [user] }
- app.mock: { route: "GET /api/cart", patch: { coupon: "SPRING" }, remove: [items.0, totals.discount] }
```

Si la respuesta no tiene esa ruta, queda como estaba. Cuando la respuesta entera es una lista, se usa `remove` solo (`remove: ["0"]` quita su primer elemento): un `patch` no se puede combinar con una lista. `remove` necesita un agente que lo conozca; con uno anterior el paso falla y dice que es anterior a `mock --remove`.

`route` coincide con una petición cuya ruta y consulta lo contienen. Si empieza con `^`, es una expresión regular sobre ellas: `GET ^/api/user$` es solo esa ruta. Los comodines de `app.wait` valen aquí también: con `POST /api/steps/*/complete`, el `*` acepta cualquier id en ese tramo, y `**` acepta varios tramos seguidos. Una ruta que termina en `$` pero no empieza con `^` se rechaza al leer el caso, porque no coincidiría con nada, y el error propone las dos rutas que pudiste haber querido escribir.

`times` limita cuántas peticiones contesta la regla y tiene que ser un entero desde 1. Para que conteste todas las que coincidan, no lo pongas. `times: 0` se rechaza, al ejecutar y con `--dry-run`, porque esa regla no contestaría ninguna. Si una regla nunca coincidió, al final de la ejecución aparece con el motivo más probable: su `times`, un cliente HTTP nativo que las reglas no contestan, o un reinicio o relanzamiento entre el mock y la petición.

Una regla que pone un caso dura hasta que el caso termina, en cualquier destino: si dentro del caso se reinicia la app (por ejemplo, una macro de inicio de sesión que llama al `reset` de la app), la regla sigue. Cada caso empieza y termina sin reglas. Una regla puesta a mano con `lynkeus mock` sí se pierde cuando un host reinicia la app, salvo que sea `--sticky`.

Si el caso empieza con pasos `app.mock` (antes de cualquier otro paso que use la app) y corre en un host que la corrida arranca solo para él, como Lynkeus FastSim o un host headless por caso, esas reglas ya están activas desde la primera petición de la app. La corrida se las pasa al host al arrancarlo, antes de que cargue la app, así que también se responde lo que la app pide mientras carga. En un Simulator, un emulador o un host que la corrida reusa entre casos, las reglas se ponen cuando la app se conecta, después de lo que pidió al abrir. Un mock dentro de `on:`, con un valor `{{…}}` o que viene después de otro paso se pone cuando llega su paso.

```yaml
- app.mock: { route: "GET /api/orders", status: 500, delayMs: 3000 }
- app.mock: { route: "POST /api/orders", lost: true, times: 1 }
- app.mock: clear
```

Para que un estado de carga se quede en pantalla, retén la petición, revisa la pantalla y después suéltala:

```yaml
- app.mock: { route: "GET /api/orders", hold: true }
- app.press: "#refresh"
- app.see: "#orders-spinner"
- app.mock: { release: true }
- app.see: "#orders-list"
```

Con `lost: true`, la petición sale y el servidor la recibe y actúa; lo que se pierde es solo la respuesta, y a la app le llega un fallo de red. Es lo mismo en el host sin pantalla y en un simulador, un emulador o un teléfono. Hasta 0.5 un dispositivo hacía fallar la petición sin enviarla.

Una petición que contestó un mock (o cuya respuesta se perdió) queda marcada como `mocked` en el registro de peticiones y en la traza de la app, y la evidencia de un caso fallido la lista con `(mocked)`. Las reglas que explican un fallo, como «el backend respondió 500 (error del servidor, no de la app)», leen solo lo que respondió el servidor: un 500 que puso el propio caso no se le atribuye al backend.

A veces una macro pone una regla que solo algunos casos usan. Márcala con `optional: true` y Lynkeus no avisa si nadie la necesitó; también vale para las reglas de `socket`.

En las demás, si al terminar el caso una regla no coincidió con ninguna petición, el resultado lo avisa y dice qué pidió la app a la red desde el primer mock: `mock rule GET /api/products never matched; GET /api/v2/products went to the network`. Casi siempre es una ruta mal escrita; `lynkeus requests` muestra lo que la app pide de verdad. El aviso dice en qué difiere: la ruta coincide pero el método es otro, la regla incluye un host (solo se compara la ruta con su query), o la app pidió esa ruta antes de que existiera la regla, por ejemplo al abrir o después de un reinicio, y el mock llegó en un paso posterior. En ese último caso el aviso dice `the app asked for … before the rule was set`. Una regla coincide con cualquier petición cuya ruta contenga la suya, y no importa si una de las dos termina en barra: la ruta `/v1/eligibility/` copiada de un dispositivo sirve igual para `/v1/eligibility?eligible=true` en el host headless. Desde 0.7.7 el dispositivo guarda la URL tal como la escribió la app, sin la barra extra ni los parámetros repetidos que agregaba el polyfill de URL de React Native.

Una clave que el comando no reconoce hace fallar el paso con `<comando> has no <clave>`. Un verbo que no corresponde a ningún comando ni a ningún macro falla con `app.<nombre> is not a step: Lynkeus has no command <nombre>, and the project declares no macro for it`.

### Una sesión guardada en el keychain

Hay apps que guardan su sesión en el keychain (`react-native-keychain`) y la recuperan al abrir: un SDK de login, por ejemplo, que vuelve a cargar al usuario a partir de los tokens que dejó ahí. Para que un caso empiece con esa sesión, carga los datos con el comando `keychain` del host y relanza la app para que los lea:

```yaml
- app.call: { command: keychain, params: { set: { session-token: "eyJhbGciOi…", session-refresh: "r-123" } } }
- app.relaunch
```

`set` asocia cada servicio (la opción `service` que la app le pasa a `getGenericPassword`) con su contraseña, o con `{ username, password }`. Con `null` se borra ese servicio. La respuesta dice qué servicios quedaron. Si una librería arma el servicio a partir de una clave propia, usa el nombre que le llega al keychain, no la clave: `auth:token` puede terminar como `auth-token`, y el adaptador de almacenamiento de la app muestra cuál es.

Esos datos son almacenamiento de la app, así que sobreviven a un relanzamiento y se borran en el reinicio entre casos. Lo tiene el host headless, y también un kit de Lynkeus FastSim que lo incluya. En un simulador, un emulador o un teléfono el keychain es del dispositivo, y el paso queda como `unsupported`. Las peticiones con las que la app recupera la sesión (renovar el token, cargar el usuario) necesitan sus propias reglas de `app.mock`, puestas antes del relanzamiento. Cuando el relanzamiento arranca un proceso nuevo, el runner vuelve a poner las reglas recién cuando la app se conecta; si una petición tiene que esperar a un paso posterior, retenla con `hold: true` y suéltala con `release: true`.

## Verbos que preparan y leen el backend

### Fixtures

Los **fixtures** son los datos de prueba que un caso prepara en el backend: un usuario, un pedido, un saldo. Cualquier paso cuyo nombre no empieza con `app.`, y que no es `assert` ni `exec`, es un fixture. Lynkeus se lo envía a tu servidor de fixtures como una línea de JSON y lee una línea de respuesta.

```yaml
- create_user: { as: u, name: "Ana", plan: "pro" }
- give_points: { user: u, points: 25 }
```

| Parámetro | Qué hace |
|---|---|
| `as` | Guarda la respuesta bajo ese alias. No se envía al servidor. |
| los nombres declarados en `cases.refs` | Se reemplazan por el campo correspondiente del alias que nombran. También pueden nombrar una parte del alias: `user: p.user` toma `user_id` del objeto `user` que guardó `as: p`, igual que `{{p.user.user_id}}`; si esa parte ya es el id (`user: p.owner_id`), se envía tal cual. Ver [Configuración](/es/reference/configuration/#casesrefs). |
| todo lo demás | Llega al servidor tal como está escrito. |

Antes del primer caso, Lynkeus le pregunta al servidor qué fixtures responde. Si un caso nombra uno que no está en esa lista, se rechaza antes de ejecutar nada, en lugar de fallar a la mitad con el backend ya modificado. El protocolo completo está en la guía de [Fixtures](/es/guides/fixtures/).

Un fixture puede ir en cualquier lugar de `steps`, no solo en `setup`. Entre dos pasos de la app se ejecuta en ese momento: sirve para avanzar el backend mientras la app muestra una pantalla, por ejemplo aprobar una solicitud que la app muestra como pendiente. La app ve el cambio la próxima vez que consulta al backend: al refrescar, al volver a abrir la pantalla o tras `app.relaunch`. `assert` y `exec` también van en `steps`.

```yaml
steps:
  - app.wait: Application.Pending
  - approve_application: { user: u }
  - app.press: "#refresh"
  - app.wait: Application.Approved
  - assert: { user: u, path: application.status, equals: approved }
```

Si el proyecto no declara `cases.fixtures`, un paso así falla con `<nombre> is not a step Lynkeus has, and the project declares no fixtures (cases.fixtures in lynkeus.config.json)`.

### `assert`

Lee el backend y comprueba un valor. Llama al fixture de inspección (`inspect`, o el que nombre `cases.inspect`) y compara un campo de su respuesta.

```yaml
- assert: { user: u, path: points, equals: 25 }
- assert: { user: u, path: orders.0.status, matches: "^(paid|shipped)$" }
- assert: { user: u, path: orders.*.id, includes: "ord_42" }
```

| Parámetro | Qué hace |
|---|---|
| `path` | Obligatorio. La ruta del campo, con puntos: `a.b.0.c`. Un número es una posición en una lista. `a.*.b` reúne el campo `b` de cada elemento de la lista `a`. Terminada en `length`, da cuántos elementos tiene una lista (o cuántos caracteres un texto): `{ path: accounts.length, equals: 2 }`. |
| un comparador | Obligatorio. Uno de la tabla de abajo. |
| `timeoutMs` | Milisegundos durante los que el paso vuelve a consultar el backend, cada medio segundo, hasta que el valor cumple. Sirve cuando el backend registra el cambio un rato después de que la app lo muestra, como un crédito que asienta un proceso en segundo plano. Sin este parámetro, `assert` consulta una sola vez. |
| todo lo demás | Se le pasa al fixture de inspección, con las mismas reglas de `refs` que cualquier fixture. |

| Comparador | Pasa cuando |
|---|---|
| `equals` | El valor es igual. Si los dos lados son números, se comparan como números; si no, como texto. |
| `near` | El valor es un número a no más de 0,01 del esperado. |
| `gte` | El valor es un número mayor o igual. |
| `lte` | El valor es un número menor o igual. |
| `includes` | El texto contiene al esperado. En una lista, algún elemento lo contiene; si lo que esperas es un objeto, alcanza con que un elemento tenga esos campos con esos valores (`includes: { id: 3 }`). También se puede escribir `contains`, como en `app.see`. |
| `matches` | El valor, como texto, coincide con la expresión regular. Empiézala con `(?i)` para que no distinga mayúsculas: `"(?i)paid"`. Una lista o un objeto se lee como su JSON: `["usd","eur"]`, `{"state":"approved"}`. |
| `present` | Con `true`, el campo existe y no es `null`. |
| `absent` | Con `true`, el campo no existe o es `null`. |

El fixture de inspección recibe además un parámetro `section`, con el primer segmento de `path`. Un servidor que arma su respuesta por partes puede calcular solo esa. Varios `assert` seguidos sobre la misma sección leen una única respuesta.

Cuando no coincide, el error dice el valor que encontró: `points is 20`. Con `timeoutMs` agrega cuántas consultas hizo: `points is 20 (read 11 times in 5000 ms)`.

### `exec`

Ejecuta un comando de shell, para lo que no encaja en un fixture.

```yaml
- exec: "bin/rails runner 'Feature.enable(:new_checkout)'"
- exec: { run: "node scripts/last-otp.mjs {{u.phone}}", as: otp }
- app.type: { text: "{{otp.code}}", target: "#otp-input" }
```

| Parámetro | Qué hace |
|---|---|
| `run` | El comando. |
| `as` | Guarda la salida bajo ese alias. Si la salida contiene un objeto JSON, se guarda ese objeto. Si no, se guarda `{ out: "<la salida>" }`. |

El comando se ejecuta desde la carpeta del archivo de configuración que declara `cases`, con el entorno de Lynkeus y un límite de 120 segundos.

## Condiciones `on:`

Un mismo caso corre en un host sin pantalla y en un dispositivo. Lo que solo uno de los dos necesita, como cerrar una pantalla nativa que el host sin pantalla nunca muestra, se escribe en un bloque `on:` con sus pasos bajo `do:`. En los demás hosts esos pasos quedan como omitidos.

```yaml
steps:
  - app.press: "#open-camera"
  - on: device
    do:
      - app.press: "364,84"     # el botón de cerrar de la cámara nativa
  - on: headless
    do:
      - app.scan: "https://pay.example/abc"
```

| Condición | Se cumple cuando |
|---|---|
| `device` | La app corre en un simulador, un emulador o un teléfono, con toques reales. |
| `headless` | La app corre en el host sin pantalla, en Node. |
| `fastsim` | La app corre en un host de Lynkeus FastSim. |
| `host` | La app corre en cualquiera de los dos hosts, el sin pantalla o FastSim. |
| `ios`, `android` | La app corre en un dispositivo de esa plataforma: el simulador de iOS, el emulador de Android o un teléfono Android. Nunca en un host, aunque dibuje para esa plataforma. |
| `fastsim:ios`, `fastsim:android` | La app corre en un host de FastSim de esa plataforma. |
| `headless:ios`, `headless:android` | La app corre en el host sin pantalla, con el diseño de esa plataforma. |
| `platform:ios`, `platform:android` | La app informa esa plataforma, corra donde corra. |
| `has:<comando>` | La app registró ese comando. Sirve cuando un build tiene comandos que otro no. |
| `!<condición>` | Lo contrario de cualquiera de las anteriores: `!ios`, `!has:reset`. |

Los nombres de plataforma se leen igual que en los `targets:` de un caso, donde `ios` es el dispositivo y `fastsim:ios` el host. Por eso un `exec: xcrun simctl …` dentro de `on: ios` no se ejecuta nunca en el host sin pantalla.

Dentro de `do:` puede ir otro bloque `on:`. Un paso anidado corre solo donde se cumplen todas las condiciones que lo rodean:

```yaml
steps:
  - on: platform:android
    do:
      - on: device
        do: { exec: "adb shell pm grant com.example.app android.permission.CAMERA" }
      - on: host
        do: { app.call: { command: grantCamera } }
```

Un bloque con `do:` y sin `on:` se rechaza, igual que una condición que Lynkeus no conoce. `--dry-run` revisa las dos cosas antes de correr nada, tanto en el caso como en las macros que llama.

Antes de 0.7.7, `ios` y `android` se cumplían en cualquier lugar donde la app informara esa plataforma, incluidos el host sin pantalla y FastSim. Ese significado ahora se escribe `platform:ios`.

Si en una corrida que incluyó FastSim o el host sin pantalla ninguna plataforma cumplió `ios`, `android` o `device`, la corrida termina con una línea que nombra la condición, cuántos pasos se saltaron y en qué casos. Así un bloque que nunca corrió no se confunde con uno que pasó.

Antes de 0.7.7, `headless` también se cumplía en FastSim. Pero FastSim corre la app como un dispositivo, así que un paso pensado para el host en Node (por ejemplo, un control de texto que reemplaza a uno nativo) no le corresponde. Para un paso que necesitan los dos hosts, usa `host`.

## Referencias `{{…}}`

En cualquier valor de un paso puedes escribir una referencia entre llaves dobles. Se reemplaza justo antes de ejecutar el paso.

| Referencia | Qué vale |
|---|---|
| `{{alias.campo}}` | Un campo de lo que respondió un paso anterior con `as: alias`. La ruta admite puntos, posiciones y `*`, igual que en `assert`. |
| `{{alias}}` | La respuesta completa; dentro de un texto más largo, en JSON. Si ningún paso guardó ese nombre, queda escrito tal cual. |
| `{{random.letters}}` | Seis letras minúsculas al azar. |
| `{{random.digits}}` | Seis dígitos al azar. |
| `{{random.letters.nombre}}`, `{{random.digits.nombre}}` | Lo mismo, pero sorteado una sola vez por caso: todas las veces que aparece `nombre` en el caso vale lo mismo. |
| `{{env.NOMBRE}}` | La variable de entorno `NOMBRE`. |
| `{{matrix.clave}}` | El valor de esa clave en la combinación que se está ejecutando. |
| `{{param.nombre}}` | Dentro de un macro: lo que el caso le pasó. |

```yaml
setup:
  - create_user: { as: u, email: "qa-{{random.letters}}@example.com" }
steps:
  - app.type: { text: "{{u.email}}", target: "#email-input" }
  - app.see: { text: "Hola, {{u.name}}" }
```

Un valor que es una sola referencia conserva su tipo: `points: "{{u.points}}"` llega como número si la respuesta tenía un número. Dentro de una frase, la referencia se convierte en texto.

Dos errores frecuentes:

- `no alias 'u' (add 'as: u' to the step that creates it)`: nombraste un alias que ningún paso anterior guardó.
- `{{u.email}} is empty`: el alias existe, pero ese campo no está en la respuesta o es `null`.

### Un mismo valor al azar en varios pasos

Cada vez que escribes `{{random.letters}}` sale un valor nuevo, así que no sirve para escribir algo en un paso y buscarlo en otro. Para eso, ponle un nombre después del tipo. El primer uso lo sortea y los siguientes lo repiten:

```yaml
steps:
  - app.type: { text: "Viaje {{random.letters.titulo}}", target: "#title-input" }
  - app.press: "#save"
  - app.see: { text: "Viaje {{random.letters.titulo}}" }
```

El nombre vale para todo el caso, también dentro de sus macros, y el caso siguiente sortea otro. `{{random.letters.titulo}}` y `{{random.digits.titulo}}` son valores distintos.

### Valores al azar repetibles

`{{random.letters}}` y `{{random.digits}}` son distintos en cada ejecución. Eso evita choques entre ejecuciones, pero impide comparar las pantallas de dos ejecuciones, porque los nombres cambian.

Desde la versión 0.3.0, con la variable de entorno `LYNKEUS_SEED` definida con cualquier valor, cada caso obtiene los mismos valores todas las veces, y valores distintos de los del caso de al lado.

```bash
LYNKEUS_SEED=1 npx lynkeus case run --out run --screenshots
```

## Matrices

Un caso que debe correr con varias entradas lo declara en su encabezado. Se ejecuta una vez por cada combinación.

```md
---
id: signup
matrix: { locale: [en, fr], login: [phone, email] }
---
steps:
  - app.call: { command: setLocale, params: { locale: "{{matrix.locale}}" } }
  - app.press: "#login-with-{{matrix.login}}"
```

Este ejemplo produce cuatro ejecuciones. Cada una lleva la combinación en su id: `signup[locale=en,login=phone]`, `signup[locale=en,login=email]`, y así.

`{{matrix.clave}}` se reemplaza en todo el archivo, encabezado incluido, antes de analizarlo. Una referencia a una clave que no está en `matrix` se rechaza con `{{matrix.x}} is not in its matrix`.

Si varios datos van juntos, escríbelos como objetos: `matrix: { case: [{ country: peru, button: "#a" }, { country: chile, button: "#b" }] }`, y léelos con `{{matrix.case.country}}`. Cada corrida lleva el nombre del primer valor (`signup[case=peru]`) o, si dos lo comparten, su lugar en la lista.

## Macros

Un **macro** es un paso propio del proyecto: un nombre que representa una secuencia de pasos. Se declaran en `cases.macros`, en `lynkeus.config.json`, y se usan en los casos como cualquier otro verbo.

```json title="lynkeus.config.json"
{
  "cases": {
    "macros": {
      "app.login": [
        { "app.call": { "command": "reset" } },
        { "app.deeplink": "myapp://dev-login?user={{param.as.user_id}}" },
        { "when": "wait", "do": { "app.wait": "{{param.wait}}" } }
      ]
    }
  }
}
```

```yaml
steps:
  - app.login: { as: u, wait: Home.Main }
```

Dentro del macro, `{{param.x}}` es lo que el caso pasó en la clave `x`. Si el valor de un parámetro es el nombre de un alias, el parámetro es ese alias: por eso `{{param.as.user_id}}` lee el `user_id` del usuario `u`. Un nombre con puntos apunta a una parte del alias: si un fixture devolvió el usuario un nivel más adentro (`{ user: { user_id } }`, guardado como `p`), `as: p.user` le pasa ese usuario al macro. Si el caso pasa un valor simple en lugar de un objeto, está en `{{param.value}}`.

Un paso del macro puede ser condicional. Se escribe como un objeto con `do` y una o más condiciones:

| Clave | Qué hace |
|---|---|
| `do` | El paso que se ejecuta si las condiciones se cumplen. |
| `when` | Ejecuta el paso solo si la condición se cumple. Con una lista, tienen que cumplirse todas. |
| `unless` | Lo contrario: omite el paso si la condición se cumple. Con una lista, basta con que se cumpla una. |
| `on` | Una condición de host, igual que [`on:`](#condiciones-on) en un caso. `do` puede ser un paso o una lista de pasos. |

Las condiciones de `when` y `unless` tienen tres formas:

| Condición | Se cumple cuando |
|---|---|
| `"wait"` | El caso pasó ese parámetro, y su valor no es `false`, `null` ni `none`. |
| `"method=phone"` | El caso pasó ese parámetro con ese valor. |
| `"ran:app.login"` | Ese verbo ya se ejecutó antes en este caso. |

En `on` valen las mismas condiciones que en un bloque `on:` de un caso, también `has:<comando>` y el `!` delante. Sirve para un comando de la app que solo algunos builds registran: el macro lo llama donde existe y hace otra cosa donde no.

```json
"app.signedIn": [
  { "on": "has:session", "do": { "app.call": { "command": "session", "params": { "user": "{{param.user}}" } } } },
  { "on": "!has:session", "do": [{ "app.type": { "target": "#email", "text": "{{param.user}}" } }, { "app.press": "#sign-in" }] }
]
```

Antes de correr, Lynkeus revisa que la app registre en su código cada comando que llama un caso, y si falta alguno el caso falla sin empezar. Las llamadas que están dentro de una entrada con `on` no entran en esa revisión, porque puede que no se ejecuten en todos los destinos. Si una de ellas se ejecuta donde el comando no existe, falla ese paso.

Un macro cuenta como un solo paso del caso. En el reporte aparece como una línea, y las peticiones que espera son las que provocó desde su primera acción. Si falla uno de sus pasos, el error del caso empieza por ese paso, aunque esté dentro de otro macro: `in app.login step 2/4 app.press #submit: …`.

## Interrupciones

Una **interrupción** es algo que la app puede poner en medio de cualquier paso: una pantalla de bloqueo, un aviso de consentimiento. En lugar de prever esa pantalla en cada caso, la declaras una vez en `cases.interruptions`, junto con los pasos que la quitan.

```json title="lynkeus.config.json"
{
  "cases": {
    "interruptions": [
      { "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }
    ]
  }
}
```

| Clave | Qué hace |
|---|---|
| `see` | El objetivo que delata la interrupción: un texto de objetivo (`"#unlock-keypad"`, `"Not now"`), o `{ "testId": … }` o `{ "text": …, "contains"?: true }` (con `contains`, cualquier elemento cuyo texto lo incluya). Si la lista tiene otra forma, la corrida no empieza y el error dice qué forma espera. |
| `do` | Los pasos que la resuelven. Pueden ser macros. |
| `unless` | Opcional. Una expresión regular, sin distinción de mayúsculas, que se prueba contra las palabras que el paso muestra: sus objetivos, textos, testIDs y lo que escribe. Las rutas y las peticiones que nombra no cuentan. Basta con que aparezca en cualquier parte: `pin` también atrapa `#spinner` y `pin_code`. Para la palabra sola, escribe `\bpin\b` (el `-` corta una palabra, el `_` no). Si el paso coincide, trata justamente de la interrupción y se deja en paz. |

Lynkeus busca las interrupciones antes de cada `app.press`, `app.type`, `app.swipe` y `app.see`, en cada vistazo de un `app.wait` (más o menos una vez por segundo) y otra vez justo cuando termina cualquier `app.wait`, sea de una ruta, de una petición o de un tiempo fijo. Es al terminar una espera cuando más suele aparecer la hoja que una pantalla abre al llegar. Mientras corren los pasos `do` de una interrupción no busca otras. Si encuentra una presente, ejecuta sus pasos y después sigue con el paso original.

Un paso que nombra el `see` de una interrupción (esperarla, pulsarla, comprobarla) o cuyo valor coincide con su `unless` se ocupa de ella, y Lynkeus no la toca en ningún vistazo de ese paso. Así, que se dispare o no nunca depende de cuánto tardó en aparecer. Cuidado con lo que abarca `unless`: `"unless": "pin"` también coincide con una espera de `Profile.ChangePin`.

Cada vez que una interrupción se ejecuta, la salida del caso lo anota (`⤷ cases.interruptions[0] (#unlock-keypad) was on screen: ran app.unlock`). Y si el paso falla, el error agrega entre paréntesis qué interrupción se ejecutó durante él, o cuál estaba en pantalla y quedó sin tocar, y por qué.

En el ejemplo, `unless: "keypad"` evita un ciclo: un caso que prueba el teclado de desbloqueo con `app.press: "#unlock-keypad-1"` no se interrumpe a sí mismo.

## Qué peticiones cuentan

Cuando un paso busca una petición, con `app.see` o `app.wait` y el parámetro `request`, no mira todo lo que la app pidió alguna vez. Cuenta solo las peticiones que empezaron después de que comenzara el último paso de acción: un `app.press`, un `app.type`, un `app.nav`.

La razón es que una pantalla anterior pudo haber hecho la misma petición. Sin este límite, esa petición vieja pasaría por la que provocó tu acción.

Con `absent: true` el límite es el mismo. `app.see: { request: "GET /api/membership", absent: true }` después de un toque comprueba que ese toque no provocó la petición, no que la pantalla nunca la hizo. Si la pantalla la pidió al abrirse, antes del toque, queda fuera de lo que se cuenta y la comprobación pasa, con una advertencia que nombra esa petición anterior. Para comprobar toda la visita a la pantalla, pon `app.requests: mark` antes del paso que la abre.

Los pasos que solo observan (`app.see`, `app.wait`, `app.event`) no mueven ese punto de partida. Por eso puedes encadenar varias comprobaciones después de una acción:

```yaml
- app.press: "#pay-button"
- app.see: { request: "POST /v1/payments", status: 201 }
- app.see: { request: "GET /v1/orders" }
```

Cuando necesitas mirar más atrás, `app.requests: mark` fija el punto a mano. La marca vale hasta que un paso encuentra la petición que buscaba.

## El resultado de un paso y de un caso

Cada paso termina en uno de cuatro estados:

| Estado | Qué significa |
|---|---|
| `passed` | Se ejecutó y salió bien. |
| `failed` | Se ejecutó y falló. |
| `skipped` | No se ejecutó: su condición `on:` no se cumplía, era un `app.press` opcional sin nada que pulsar, o un paso anterior ya había fallado. |
| `unsupported` | El host donde corre el caso no puede hacerlo. |

Un paso queda `unsupported` cuando pide algo que ese host no tiene: un comando del host sin pantalla (`app.network`, `app.clock`, `app.scan`) en un simulador. En el reporte se lee `this host has no <comando>`. No es un fallo de la app. Un comando que tu app debía registrar y no está no cuenta como esto: el paso falla. El caso se detiene ahí, cuenta como uno que no puede ejecutarse en este host y no hace fallar la ejecución.

Un caso termina como `passed`, `failed` o `unsupported`. Uno que falla se ejecuta una vez más antes de darse por fallido; si pasa en el segundo intento, el reporte lo marca como aprobado al reintentar. La opción `--once` desactiva ese segundo intento.

Para revisar un caso sin ejecutarlo:

```bash
npx lynkeus case run cases/points.md --dry-run
```

`--dry-run` analiza el archivo, lista los pasos y marca los que nombran un verbo o una opción que no existe. Cada macro aparece abierto en los pasos que representa, con los `{{param.*}}` que pasó el caso ya completados, y cada bloque `on`, `when` o `unless` dice su condición.
