---
title: Escribir casos
description: "El formato de un caso en la práctica: setup y pasos, alias y valores entre llaves dobles, pasos que dependen del host, macros, interrupciones, y cómo ejecutar uno o muchos."
---

Un caso es un test escrito en un archivo que una persona puede leer de arriba abajo: qué tiene que existir, qué hace el usuario y qué debe ser cierto al final. El mismo archivo corre en un simulador, en un teléfono y en el host sin pantalla.

Esta guía es para quien escribe y mantiene los tests. Parte de un caso mínimo y va agregando lo que un proyecto real termina necesitando. La lista completa de pasos y parámetros está en la [referencia del formato](/es/reference/case-format/).

## Antes de empezar

- Ya puedes manejar la app desde la terminal ([guía](/es/guides/driving-the-app/)).
- Conoces los `testID` y las rutas de las pantallas que vas a probar. `npx lynkeus screen` te los muestra.

## 1. Crea el primer caso

```bash
npx lynkeus case init
```

Deberías ver:

```text
wrote cases/example.md
wrote cases/README.md
wrote cases/fixtures.mjs
added cases to lynkeus.config.json
next: `lynkeus case run cases/example.md --dry-run`, then make fixtures.mjs talk to your backend
```

El comando deja un caso de ejemplo, la referencia del formato y un servidor de fixtures para empezar. Los fixtures son los datos de prueba que se preparan en el backend; tienen [su propia guía](/es/guides/fixtures/). Por ahora escribe un caso que no los necesita:

```md title="cases/settings-dark-mode.md"
---
id: settings-dark-mode
title: "Ajustes: cambiar a modo oscuro"
description: >
  Quien elige el modo oscuro lo ve marcado como seleccionado.
---
steps:
  - app.press: "#settings-button"
  - app.wait: Settings.Main
  - app.press: "Dark"
  - app.see: { testId: theme-dark-selected }

expected: |
  La opción de modo oscuro queda seleccionada.
```

El archivo tiene dos partes. El encabezado, entre las líneas `---`, nombra el caso: `id` lo identifica en los reportes (si falta, se usa el nombre del archivo), y `title` y `description` explican qué demuestra. El cuerpo es YAML con tres claves:

| Clave | Qué contiene |
|---|---|
| `setup` | Lo que tiene que existir antes de empezar. Si un paso de aquí falla, el caso no continúa. |
| `steps` | Lo que hace la persona y lo que se comprueba. |
| `expected` | Una frase para quien lee: qué queda demostrado. No se ejecuta. |

Cada paso es una sola clave con su valor: `verbo: valor`.

Si la app tiene que abrirse en un idioma determinado para ese caso, escribe `launch: { locale: es-AR }` en el encabezado. Vale más que el `--locale` de la ejecución, y así una misma suite reúne casos escritos para idiomas distintos. Hace falta un host que arranque para ese caso: un `--host` compartido, un simulador, un emulador o un teléfono siguen en el idioma que tenían, y el caso lo avisa.

## 2. Revísalo sin ejecutarlo

```bash
npx lynkeus case run cases/settings-dark-mode.md --dry-run
```

`--dry-run` analiza el archivo y lista los pasos sin tocar la app. Atrapa los errores de escritura antes de gastar una ejecución: un verbo que no existe aparece como `app.pres is not a step: Lynkeus has no command pres, and the project declares no macro for it`.

## 3. Ejecútalo

Con la app abierta en el simulador:

```bash
npx lynkeus case run cases/settings-dark-mode.md
```

O sin simulador, alojando la app en Node durante la ejecución:

```bash
npx lynkeus case run cases/settings-dark-mode.md --host
```

Deberías ver cada paso con su duración y, al final, el resumen (los tiempos son ilustrativos):

```text
▶ settings-dark-mode — Ajustes: cambiar a modo oscuro
  ✅ app.press #settings-button  (71ms)
  ✅ app.wait Settings.Main  (212ms)
  ✅ app.press Dark  (64ms)
  ✅ app.see testId: theme-dark-selected  (9ms)
✅ PASSED  ✅ 4  — 0.4s
✅ settings-dark-mode
1/1 passed
```

Un paso que falla detiene el caso. La salida muestra entonces la pantalla en el momento del fallo, las últimas peticiones de la app y el porqué: cubierto, oculto tras una capa, deshabilitado, desaparecido.

### Si no quieres empezar de una página en blanco

Hay tres comandos que redactan un caso por ti, y los tres lo imprimen para que lo termines (con `--write` lo guardan en la carpeta de casos, sin pisar un archivo que ya exista):

- **`lynkeus case here <id>`** lee la pantalla que la app muestra ahora y escribe un caso que va a su ruta y comprueba hasta tres de las cosas que hay en ella. Pasa tal como queda, así que sirve de primer caso verde de un proyecto. Con `--host` levanta la app en Node para leerla.
- **`lynkeus case new <id> --to <Route>`** redacta el caso de una pantalla: el camino hasta ella; un comentario con las fixtures que ofrece tu servidor, porque qué estado necesita el caso lo decides tú; y un lugar para las comprobaciones.
- **`lynkeus fixtures describe`** lista lo que sabe hacer tu servidor de fixtures, con sus parámetros, para elegir el `setup`. `lynkeus fixtures check` verifica que cumple el protocolo.

El camino que propone `case new` sale primero de tus propios casos. Si alguno ya llega a esa pantalla, el borrador trae su `setup` y sus pasos hasta ahí, con un comentario que dice de qué caso vienen: la navegación nueva parte de una que ya funciona. Un caso llega a la pantalla si en su última ejecución aprobada estuvo en ella después de un paso, o si uno de sus pasos va a ella, la espera o la comprueba. Si ningún caso llega, usa las pulsaciones que conoce `map plan` desde `--from` (o `cases.start` de la configuración; sin ninguno, la pantalla que muestra la app o la primera que declara el navegador). Si desde ese inicio el mapa no conoce camino y no pasaste `--from`, prueba con `cases.start` y después con la primera pantalla declarada, y el comentario del borrador dice cuál usó y por qué. Cuando ningún caso pasa por la pantalla, el borrador agrega, comentado, lo que se sabe que hay en ella: los testIDs que escribe su código, los textos cortos que vieron las ejecuciones y las pulsaciones que llevan a otra pantalla.

Para saber qué falta, `lynkeus case coverage` dice qué pantallas tocan tus casos y cuáles no toca ninguno, y `lynkeus case impact` qué casos alcanza una rama. Una pantalla cuenta si un caso va a ella, la espera o la comprueba, ya sea en sus propios pasos o dentro de una macro que llama (con los parámetros que le pasa). Ojo con los bloques condicionales de una macro (`when`, `unless` u `on`): si la pantalla aparece solo ahí, por ejemplo en la rama de la macro de inicio de sesión que cierra la sesión anterior, cuenta únicamente para los casos que pasaron por ella en su última corrida aprobada. Una rama que no se ejecutó no tocó nada. La cifra principal son las pantallas a las que un caso llega caminando: tras tocar un botón, deslizar, escribir, volver atrás, abrir la app o pasar por una macro de inicio de sesión. Las pantallas a las que solo se llega saltando con `app.nav` se cuentan aparte: abrirlas de golpe prueba que se dibujan, pero no que una persona sepa llegar. Por eso un caso de cobertura recorre el camino que haría alguien desde una pantalla a la que ya llegan otros casos. `lynkeus map plan --to <Ruta>` te da los toques, y cuando la cobertura es baja `case coverage` los muestra para cada pantalla sin cubrir o alcanzada solo con un salto. Usar `app.nav` para ir al principio del recorrido está bien. La cifra tampoco cuenta pantallas a las que nadie puede llegar: una ruta muerta que nada abre, una que solo existe en compilaciones de desarrollo o una que solo abre el menú de desarrollo de React Native quedan aparte, cada una con su motivo, y con [`cases.coverage`](/es/reference/configuration/#casescoverage) puedes volver a contarlas o sacar otras explicando por qué. Cuando una pantalla depende de un estado del backend, la salida muestra qué petición de las últimas corridas (smoke o los pasos de un caso) volvió vacía o con error, en esa pantalla o en una que lleva a ella, y qué fixtures parecen armar ese estado según su descripción. `case run` guarda además en `.lynkeus/seen` por qué pantallas pasó cada caso aprobado, paso a paso, y de ahí leen los dos. Debajo de la cifra, una línea explica por qué puede no coincidir con lo que cuenta tu equipo: solo suman las pantallas a las que se llega caminando, sobre las que una persona puede alcanzar, según el grafo de rutas de esta rama. En CI, donde el checkout no trae `.lynkeus/seen`, deciden solo los pasos y las macros. Una ruta que monta un navegador (unas pestañas o una pila anidadas bajo una ruta) no es una pantalla que probar: la cobertura no la cuenta y `case impact` nunca la lista como alcanzada sin casos; las pantallas que contiene cuentan como siempre. Un cambio en el archivo que registra la app o en el componente raíz que registra alcanza todas las pantallas: salen todos los casos, y la salida dice qué archivo lo causó.

Cambiar un texto de las traducciones no arrastra todas las pantallas que importan ese archivo. Lynkeus reconoce una tabla de textos por su forma (objetos literales cuyas hojas son todas textos, anidados o no), sea cual sea su nombre, compara sus textos con los de la base y se queda con los archivos que usan una clave cambiada (`tx="settings:title"`, `t('settings.title')`, `strings.settings.title`) y con los casos cuyos pasos nombran el texto viejo o el nuevo. Las pantallas donde esos casos comprueban el texto entran en la cuenta de pantallas alcanzadas: la ruta en la que está el caso en ese paso o, si ningún paso anterior nombra una, las rutas que cubre el caso. Si ninguna fuente escribe entera una de las claves cambiadas (un hook atado a un prefijo, una clave armada en tiempo de ejecución), cuentan todos los que importan el archivo, como antes, y una línea dice qué clave fue.

Un archivo JSON de textos, como `assets/i18n/en.json`, también se trata como tabla, aunque ningún archivo lo importe: muchas apps cargan sus traducciones en tiempo de ejecución y las buscan por clave. Cuando cambia un texto, se suman los casos que nombran ese texto y los archivos que nombran la clave cambiada. Si el mensaje está en formato ICU, cuenta cada una de sus ramas de plural y select: un paso que verifica `1 reply` nombra a `{count} {count, plural, one {reply} other {replies}}`.

Renombrar o quitar un testID tampoco arrastra todas las pantallas. Si en un archivo solo cambiaron valores de `testID`, `nativeID`, `accessibilityLabel` o `aria-label`, o de opciones de un navegador cuyo nombre termina en `TestID` o `AccessibilityLabel` (como `tabBarButtonTestID` de React Navigation), o solo comentarios y formato, ese archivo no alcanza ninguna pantalla a través de sus importaciones. Alcanza los casos cuyos pasos nombran uno de esos testIDs, el viejo o el nuevo, ya sea directamente o dentro de una macro que usan, y los casos que nombran el texto de una etiqueta que cambió. Cualquier otro cambio en el archivo vuelve a contar todas las pantallas que lo importan, y los demás archivos del diff siguen alcanzando las suyas.

## Los pasos que manejan la app

Los pasos `app.*` son los comandos de la terminal con otra sintaxis. Estos son los que usarás a diario:

| Paso | Valor | Notas |
|---|---|---|
| `app.press` | objetivo, o `{ target, within?, nth?, optional?, hold?, timeoutMs? }` | Espera a que el control esté y esté habilitado. Con `optional` solo toca si está en pantalla. También acepta `{ text }` en lugar de `target`. |
| `app.type` | `{ text, target?, submit?, clear?, timeoutMs? }` | Toca primero `target`, cuando ya está en pantalla; `timeoutMs` es cuánto puede tardar en llegar. |
| `app.swipe` | `{ direction, target?, distance? }` o `{ from, to }` | |
| `app.wait` | ruta, objetivo, ms, `{ target, scroll?, enabled? }`, `{ anyOf: [objetivo, ...] }` o `{ request, status? }` | Una `request` se escribe `MÉTODO /ruta`. |
| `app.see` | objetivo, o `{ testId?, text?, route?, request?, event?, layer?, scroll?, absent?, timeoutMs? }` | Una afirmación. Todo lo que nombres debe cumplirse. |
| `app.nav` | ruta, o `{ route, params }` | Un teletransporte, para llegar a donde empieza el caso. |
| `app.back` | | |
| `app.call` | `{ command, params?, expect?, as? }` | Un comando que la app registró con `qa.register`. |

Cualquier otro comando de Lynkeus también es un paso, con sus argumentos por nombre: `app.mock`, `app.network`, `app.appstate`, `app.deeplink`.

### Probar lo que responde (o no) el servidor

`app.mock` contesta una petición antes de que llegue a la red, y sirve en el host sin pantalla y también en un simulador o un emulador:

```yaml
steps:
  - app.mock: { route: "GET /api/orders", status: 500 }
  - app.press: "#refresh-button"
  - app.see: { text: "No pudimos cargar tus pedidos" }
  - app.mock: clear
```

La ruta lleva el método y el camino de la petición, más la query si importa (`"GET /api/orders?page=2"`), y vale para cualquier servidor. Si escribes la URL completa, con `https://` y el dominio, el caso no corre: Lynkeus lo rechaza antes de empezar y te muestra cómo escribir la ruta, porque así no coincidiría con ninguna petición.

Con `lost: true`, la petición sale y el servidor la recibe y actúa, y lo que se pierde es la respuesta: a la app le llega un fallo de red, como si la conexión se hubiera caído a medio camino. Es la forma de probar qué hace la app cuando cree que algo falló y en el backend ya ocurrió (un pedido, un pago):

```yaml
steps:
  - app.mock: { route: "POST /api/orders", lost: true, times: 1 }
  - app.press: "#confirm-order"
  - app.see: { text: "No pudimos confirmar el pedido" }
  - assert: { user: u, path: orders.0.status, equals: created }
```

Antes de 0.6.0, en un dispositivo `lost: true` hacía fallar la petición sin enviarla, de modo que el servidor nunca actuaba y el mismo caso se comportaba distinto en un teléfono que en el host sin pantalla.

Una petición que contestó un mock queda marcada `(mocked)` en la evidencia del caso, en `lynkeus requests` y en `lynkeus trace`. Y si el caso falla, las razones no culpan al backend por esa respuesta: un 500 que puso el propio caso no se lee como «el backend respondió 500, es un error del servidor, no de la app».

Un objetivo se escribe como en la terminal: `#testId`, un texto, un índice o `x,y`. `within` también es un objetivo y se escribe como texto (`within: "#cart"`, `within: Today`): elige la coincidencia más cercana a ese elemento, y un objeto ahí es un error. Dos detalles son propios de los casos:

- **Donde un paso recibe `target`, también recibe `testId`**, sin el `#`: `app.press: { testId: pay-button }` equivale a `app.press: "#pay-button"`.
- **Un texto con comillas propias es siempre un texto.** Para `app.wait` y `app.see`, una palabra con mayúscula inicial como `Next` es una ruta. `app.wait: '"Next"'` espera el botón. Las comillas simples son las del YAML; las dobles, las que lee Lynkeus.

:::note[Desde 0.3.0]
`testId` en cualquier paso con `target`, `{ text }` en `app.press`, `timeoutMs` en `app.type` y las comillas propias llegan con la versión 0.3.0. Antes, esos pasos se rechazaban con `press has no testId`, `app.press needs a target` o `type has no timeoutMs`.
:::

`app.press` y `app.see` hacen más de lo que parece. Si el objetivo no está, esperan un momento por si está llegando, deslizan por si quedó más abajo y esperan otro poco por si un carrusel está por mostrarlo. Solo entonces empieza a correr el plazo del paso (3000 ms en `app.see`, salvo que indiques `timeoutMs`). Por eso rara vez hace falta escribir un deslizamiento a mano. `app.see` no da por visto lo que está tapado (una fila debajo de la barra de pestañas, por ejemplo), y con `scroll: false` solo mira lo que ya está a la vista.

### Comprobar una petición

`app.see` y `app.wait` también miran lo que la app le pidió al backend:

```yaml
steps:
  - app.press: "#pay-button"
  - app.wait: { request: "POST /api/orders", status: 201 }
```

Solo cuentan las peticiones que empezaron después de que comenzó el paso anterior. Así una petición vieja a la misma ruta no pasa por la que tu acción provocó. Si necesitas contar desde antes, el paso `app.requests: mark` pone la marca a mano.

## Guardar una respuesta y usarla después

Un paso puede guardar lo que le respondieron con `as`, y los pasos siguientes lo leen entre llaves dobles:

```yaml
setup:
  - create_user: { as: u, name: "Ana" }

steps:
  - app.type: { text: "{{u.name}}", target: "#name-input" }
  - app.see: { text: "Hola, {{u.name}}" }
```

`u` es un alias: el nombre que le diste a esa respuesta. `{{u.user_id}}` lee un campo de ella. Dentro de las llaves caben otras cuatro fuentes:

| Expresión | Valor |
|---|---|
| `{{random.letters}}` | Seis letras al azar, nuevas en cada ejecución. |
| `{{random.digits}}` | Seis dígitos al azar. |
| `{{env.NOMBRE}}` | Una variable de entorno. |
| `{{matrix.clave}}` | El valor de esta combinación de la matriz (más abajo). |

Desde la versión 0.3.0, con la variable `LYNKEUS_SEED` definida, cada caso saca siempre los mismos valores aleatorios, distintos de los del caso de al lado. Es lo que hace falta para comparar las pantallas de dos ejecuciones.

Si usas un alias que nadie creó, el caso falla con `` no alias 'u' (add `as: u` to the step that creates it) ``.

Cuando hace falta un valor que el backend nunca haya visto, como el email de un registro o un nombre de usuario, ármalo con una de esas expresiones: `email: "qa-{{random.letters}}@example.com"`. Ten en cuenta que con `LYNKEUS_SEED` el valor se repite en cada ejecución. Si el backend guarda lo que el caso crea, bórralo en el `teardown` del caso o corre sin semilla.

## Un caso, varias entradas

Cuando el mismo recorrido debe probarse con varias combinaciones, decláralas en el encabezado:

```yaml
---
id: signup
matrix: { locale: [en, fr], login: [phone, email] }
---
steps:
  - app.see: { testId: "signup-{{matrix.login}}-input" }
```

El caso corre una vez por combinación y cada ejecución lleva su nombre: `signup[locale=fr,login=phone]`.

## Pasos que solo aplican en un host

Un caso corre en un host sin pantalla y en un dispositivo. A veces uno de los dos necesita algo que el otro no, como cerrar una pantalla nativa que el host nunca muestra. Esos pasos van bajo `on`:

```yaml
steps:
  - on: device
    do:
      - app.press: "364,84"
```

`on` acepta `device`, `headless`, `ios`, `android` y `has:<comando>` (el host cuya app registró ese comando). Un `!` adelante lo invierte: `on: "!ios"`. En los demás hosts el paso se omite.

Hay un tercer resultado además de pasar o fallar. Si un paso pide algo que el host no puede hacer, como `app.network` o `app.clock` en un simulador (son del host sin pantalla), el caso se detiene ahí y se cuenta como `unsupported`: no falla la ejecución, y el mismo caso pasa donde el host sí puede.

## Secciones numeradas

En un caso largo, numera sus partes con comentarios que empiezan con un número:

```yaml
steps:
  # 1 La primera pantalla saluda
  - app.see: { text: "Hola" }

  # 2 Un PIN equivocado
  - app.type: { text: "0000", target: "#pin-input" }
  - app.see: { text: "PIN incorrecto" }

  # 3 Un PIN correcto
  - app.type: { text: "1234", target: "#pin-input", clear: true }
  - app.see: { route: Home.Main }
```

Cada paso pertenece a la sección del último comentario numerado que tiene encima (`# 3 Un PIN correcto`, o `# 2b …`). No cambian lo que hace ningún paso: sirven para leer. El reporte agrupa los pasos de un caso largo por sección, como el caso, y la línea de estado de `case run` y `lynkeus case status` dicen en qué sección está cada caso. Un paso anterior al primer comentario numerado y todos los de `setup` no tienen sección. Conviene numerarlas como numera `expected` lo que tiene que ser cierto, para casar una cosa con la otra.

## Pasos propios: macros

Cuando tres o cuatro pasos se repiten en cada caso (iniciar sesión, casi siempre), dales un nombre en `lynkeus.config.json`:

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

El caso lo usa como cualquier otro paso:

```yaml
setup:
  - create_user: { as: u }
  - app.login: { as: u, wait: Home.Main }
```

Dentro de la macro, `{{param.x}}` es lo que el caso pasó. Si un parámetro nombra un alias, vale por ese alias: por eso `{{param.as.user_id}}` lee el `user_id` de `u`. `when` ejecuta un paso solo si el caso pasó ese parámetro (`"when": "wait"`) o ese valor (`"when": "method=phone"`); `unless` hace lo contrario.

Para encontrar qué repetir no hace falta leer todos los casos. Si tres o más archivos de casos empiezan con los mismos pasos de la app, `lynkeus case coverage` termina con un aviso que nombra esos casos, cuenta los pasos y trae la entrada lista para pegar en `cases.macros`:

```text
hint: 3 cases (checkout, settings-profile, sign-up) open with the same 4 steps; declare them once under cases.macros in lynkeus.config.json and call `- app.signIn: { u: u }` instead (each case passes the alias it makes, u, which the steps read):
  "app.signIn": [{"app.type":{"target":"#email","text":"{{param.u.email}}"}}, …]
```

El nombre sale de lo que hacen los pasos. Si alguno pulsa algo que inicia sesión, registra o crea (`#sign-in` da `app.signIn`), manda el último de ellos; si no, la pantalla donde terminan (`app.goToHomeMain`). Los alias que cada caso crea en su propio `setup` pasan a ser parámetros con el mismo nombre, así la macro no lee nada que no le hayan dado. Lynkeus no toca los casos: el nombre final y dónde reemplazar los pasos quedan a tu criterio.

## Lo que se atraviesa: interrupciones

Una pantalla de bloqueo o una hoja de consentimiento pueden aparecer delante de cualquier paso. En lugar de defender cada caso, descríbelas una vez:

```json title="lynkeus.config.json"
{
  "cases": {
    "interruptions": [
      { "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }
    ]
  }
}
```

Antes de tocar, escribir, deslizar o comprobar, Lynkeus mira si `see` está en pantalla y, si está, ejecuta `do`. Un paso cuyo propio texto coincide con `unless` trata justamente de esa pantalla, y se deja en paz. Para eso solo cuenta lo que vería una persona: los destinos del paso, sus textos y sus testID. Las rutas que espera o a las que navega quedan fuera. Con `unless: "pin"`, un toque en `#pin-key-1` no dispara la interrupción, pero `app.wait: Profile.ChangePin` sí despeja la pantalla de bloqueo si aparece.

## Ejecutar uno o muchos

```bash
npx lynkeus case run                          # todos los .md de cases.dir
npx lynkeus case run cases/a.md cases/b.md    # solo estos
npx lynkeus case run --continue               # sigue con los pasos del caso aunque uno falle
npx lynkeus case run --report out.jsonl       # una línea JSON por caso
```

Sin archivos, corre todos los `.md` de la carpeta de casos, salvo `README.md`, `FORMAT.md` y `CATALOG.md`. El comando termina con código 1 si algún caso falló.

La respuesta es corta a propósito. Un caso que pasa ocupa una línea. Uno que falla dice en qué paso (`failed at step 4 of 6`), con su error, la pantalla en ese momento, las peticiones que fallaron, quedaron sin respuesta o eran simuladas, y el motivo. De la pantalla muestra lo que podrías nombrar en una comprobación: las filas de una lista se cuentan en lugar de repetirse, y los testIDs y controles van antes que los textos. Con `--verbose` aparece todo; `cases.jsonl` y `--json` lo guardan siempre completo.

Mientras escribes un caso, para ver cómo está la pantalla a mitad de camino agrega `app.dump` en ese punto. La corrida muestra la pantalla completa debajo del caso, junto con las peticiones que hizo la app desde ahí, y el caso sigue y puede pasar: no hace falta provocar un fallo para verla. Además no se desplaza, así que no cierra la hoja que querías mirar. Con `app.dump: { points: true }` también ves el centro de cada elemento, útil para arrastrar con `from` y `to`. Cuando el caso esté listo, sácalo: no comprueba nada.

Antes de armar el bundle o levantar un host, `case run` lee todos los casos. Si encuentra un paso que no puede correr, una clave que un paso no lee o un alias que ningún paso crea, se detiene en menos de un segundo y lista todos los problemas juntos.

### Reintentos

Un caso que falla se ejecuta una vez más antes de contarse como fallido. Si pasa en el segundo intento, el resumen lo dice: `⚠ passed on retry`. `--once` quita esa segunda oportunidad. Qué hacer con los casos que pasan a veces está en [tests intermitentes](/es/guides/flaky-tests/).

### Dónde tiene que pasar un caso

Eso lo decide el proyecto, una sola vez, en `lynkeus.config.json`:

```json
{ "cases": { "targets": ["fastsim:ios", "fastsim:android"] } }
```

Los destinos posibles son `headless` (la app en Node, sin pantalla), `fastsim:ios` y `fastsim:android` (Lynkeus FastSim dibujando cada plataforma), `ios` (tu app en el simulador de iOS o en un iPhone) y `android` (tu app en el emulador de Android o en un teléfono). Un equipo con Lynkeus FastSim habilitado puede declarar solo esos dos; otro puede preferir `["headless", "ios"]`. Si un caso necesita algo que solo da un dispositivo real, lleva su propia lista en el encabezado (`targets: [ios, android]`) y esa lista reemplaza la del proyecto para ese caso.

Una ejecución en un destino con nombre (`--on headless`, o `--host`) también la respeta: un caso cuyos `targets:` no incluyen ese destino se omite con una línea (`skipped on headless: login, its targets are ios, android`), no falla.

Para dar un caso por terminado, se corre en sus destinos y en ningún otro:

```bash
npx lynkeus case run cases/settings-dark-mode.md --on targets
```

```text
✅ fastsim:ios      settings-dark-mode
❌ fastsim:android  settings-dark-mode — step 5/5 app.see testId: theme-dark-selected: not on screen: {"testId":"theme-dark-selected"}
fastsim:ios 1/1 passed · fastsim:android 0/1 passed
```

Si esta máquina no tiene alguno de los destinos declarados, la respuesta lo nombra con el motivo y la última línea avisa `⚠ check incomplete`: la comprobación quedó a medias y el comando termina con código 1, porque el caso no se probó en todos los lugares donde tiene que pasar. Si el proyecto todavía no declaró destinos, `--on targets` no corre nada y los pide. `npx lynkeus status` sugiere una lista según lo que hay en la máquina (FastSim para cada plataforma de la app si está instalado; si no, `headless` y las plataformas para las que se compila la app), y `npx lynkeus init` la escribe cuando falta. Revísala y cámbiala si no es la que quieres.

Mientras escribes el caso, `case run` a secas sobre la app conectada sigue siendo la vuelta rápida.

### En todos los destinos a la vez

`--on all` corre el caso en todo lo que esta máquina puede ejecutar, haya sido declarado o no:

```bash
npx lynkeus case run cases/settings-dark-mode.md --on all
```

```text
✅ ios        settings-dark-mode
✅ android    settings-dark-mode
✅ headless   settings-dark-mode
○ fastsim:ios not available: no ios bundle under .lynkeus: make one with …/bin/fastsim-bundle … ios, or pass --bundle
○ fastsim:android not available: not installed: `lynkeus fastsim install --platform android`
ios 1/1 passed · android 1/1 passed · headless 1/1 passed · fastsim:ios not available · fastsim:android not available
```

Cada caso ocupa una línea por destino. También puedes nombrar los destinos separados por comas: `ios`, `android`, `fastsim:ios`, `fastsim:android` y `headless`; `all` equivale a esos cinco, y `fastsim` a secas usa el último bundle que hiciste, sea de la plataforma que sea. Corren al mismo tiempo, así que revisar varios tarda más o menos lo que tarda el más lento.

Si tienes abiertos un simulador de iOS y un emulador de Android, las dos apps se conectan al mismo puerto de Lynkeus y cada una queda en su propia conexión. No hace falta recompilar ninguna app ni cambiarle el puerto. Eso sí, los dos destinos de dispositivo van por turnos: primero `ios` corre sus casos y después `android` los suyos. Las dos apps llaman al mismo puerto, y si una se reiniciaba mientras corría la otra, podía volver por la conexión equivocada y los casos terminaban en el flujo del otro dispositivo. La ejecución lo avisa con una línea al empezar. Los destinos de host (`headless`, FastSim) tienen sus propios puertos y corren al mismo tiempo que los de dispositivo. El destino `simulator` sigue existiendo y significa la app de dispositivo que esté conectada, sea cual sea la plataforma; con dos apps abiertas, es la última que se conectó (en Android su línea dice `emulator`). Los comandos interactivos (`screen`, `press` y compañía) manejan una sola app por vez: la que está conectada al puerto. La primera respuesta después de que llama la otra dice de qué app viene, que la otra espera su turno (es lo normal con dos dispositivos, no un error) y que `--on` la alcanza.

Con `all` o con una lista de nombres, si en esta máquina falta un destino la respuesta lo dice una vez y explica por qué, sin dar la ejecución por fallida: no hay un simulador o emulador de esa plataforma encendido, o su app no se conectó en 3 segundos, el modo headless no está preparado (`npx lynkeus headless init`), o FastSim no está instalado, no tiene un bundle o el servicio no da acceso. Cada destino de FastSim usa el último bundle de su plataforma dentro de `.lynkeus`, o el que indiques con `--bundle`. Basta con que el caso falle en un destino que corrió para que el comando termine con código 1; la línea dice el paso y el error, y `--verbose` agrega la pantalla y las peticiones.

`all` nunca enciende un simulador o un emulador, ni instala la app: usa los dispositivos que ya están encendidos con la app abierta, y uno apagado aparece como no disponible. Así que en una máquina donde no hay que encender nada, `--on all` no enciende nada. Si además no quieres tocar un dispositivo que ya está corriendo, nombra solo los hosts: `--on headless,fastsim:ios,fastsim:android`. Lo único que puede hacer en un dispositivo encendido es volver a abrir la app cuando está abierta pero no se conecta (trabada después de recargar), igual que cualquier conexión.

### Varios casos a la vez

Cada trabajo en paralelo necesita su propio host, y cada host marca a su propio puerto. Arranca un host por puerto y dile a `case run` cuáles son:

```bash
# En dos terminales (el token del proyecto está en .lynkeus/token)
LYNKEUS_PORT=8123 npx lynkeus headless start
LYNKEUS_PORT=8124 npx lynkeus headless start

# En una tercera
npx lynkeus case run --jobs 2 --ports 8123,8124
```

Los casos más largos empiezan primero, para que los trabajos terminen juntos; `--in-order` respeta el orden dado. Sin `--ports`, Lynkeus elige puertos libres después del que usa la app conectada y los muestra al empezar. Si `--ports` trae menos puertos que trabajos verás `--jobs and --host-command need a driver port per job: --ports with 2`.

Los casos que corren uno al lado del otro comparten el backend. Un caso que cambia lo que ven todos (un flag global, un ajuste para todos los usuarios) rompería a los que corren a su lado: un inicio de sesión que debía rechazarse entra porque otro caso encendió el flag. Márcalo con `exclusive: true` en su encabezado y corre solo: espera a que terminen los que están en curso, ningún otro empieza hasta que termina, y su `setup` nunca se prepara por adelantado. Con `--on`, eso vale para todos los destinos a la vez: mientras el caso corre en FastSim iOS, tampoco corre nada en FastSim Android.

```yaml
---
id: login-blocked-by-flag
exclusive: true
---
```

Sumar trabajos no siempre acelera la corrida, porque todas las apps le hablan al mismo backend. Un servidor de desarrollo local (un solo proceso que recarga el código cuando cambia) suele aguantar unas dos apps a la vez. Con más, las peticiones tardan varios segundos o responden 503 o 429, los inicios de sesión vencen y los toques se quedan esperando datos: la corrida tarda más y falla más. Antes de subir, mide la suite con `--jobs 1` y con `--jobs 2`, y recuerda que con `--on` cada destino suma esa misma cantidad de apps. Un backend levantado como en producción (el código cargado una vez, varios workers) soporta más.

La máquina también pone un tope. Cada host de FastSim o headless ocupa más o menos un núcleo, así que cuando hay más hosts a la vez que núcleos (cada destino con host en `--on` arranca tantos como trabajos haya, pero nunca más que los casos que le tocan: un destino con 2 casos arranca 2), sumar trabajos solo vuelve más lento cada caso y manda más casos a un segundo intento. Si una corrida arranca más hosts que núcleos, `case run` lo avisa y propone la mayor cantidad de trabajos que entra, contando los hosts que cada destino arranca de verdad. Con 10 núcleos, dos destinos de 95 casos y uno de 2 admiten 4 trabajos (10 hosts): esa corrida tardó 160 s, y con 3 trabajos, 181 s. Correr dos destinos a la vez puede tardar más que correrlos uno detrás del otro.

Filmar baja todavía más ese tope, porque cada host filmado además codifica su video y necesita unos cuatro núcleos. En una máquina de 10 núcleos, los mismos 138 casos que pasaban sin filmar con 10 trabajos fallaron 13 veces con `evidence` y 8 trabajos; con 4, siete necesitaron un segundo intento; con 2 pasaron todos. `evidence` y `case run --video` avisan cuando hay más de un host filmado cada cuatro núcleos, y `evidence` lo pone en su propia respuesta.

`--host-command <comando>` va un paso más allá: arranca un host nuevo para cada caso y lo detiene al terminar. En el comando, `{port}` es el puerto al que debe marcar el host y `{job}` el número de trabajo.

### Seguir una ejecución larga

Una suite grande tarda. Mientras corre, `case run` mantiene en la terminal una línea de estado con los casos hechos y fallidos, el tiempo transcurrido y el que falta, y qué corre cada trabajo y en qué sección. Escribe además `progress.ndjson` (en `--out`, o en `.lynkeus/last-run.progress.ndjson`), y desde otra terminal `lynkeus case status` dice dónde va, durante la ejecución o después. Los detalles están en la [referencia de `case run`](/es/reference/cli/#seguir-una-ejecución-larga).

### Si el host se cae

Con `--host`, si el host muere a mitad de la ejecución o su app deja de contestar, `case run` arranca otro antes del caso siguiente. El caso que lo perdió sigue fallando, y sus razones dicen cómo terminó el host, con sus últimas líneas y su registro. Antes de cada caso, además, lo reinicia si su heap pasó del 60 % de su límite (`--host-heap` cambia ese porcentaje).

## Cómo funciona

`case run` abre una sola conexión con la app y envía por ella los mismos comandos de la terminal. Antes del primer caso arranca el comando de fixtures y lo mantiene vivo. Además, espera lo que solo un dispositivo hace: la inercia de un paginador después de levantar el dedo, o una pantalla que todavía se está deslizando hacia su lugar. Por eso el mismo archivo sirve en ambos hosts sin pausas escritas a mano.

## Problemas frecuentes

**`no frontmatter (a case starts with --- and its id)`.** El archivo no empieza con el encabezado entre líneas `---`.

**`must be one step, as verb: value`.** Un elemento de la lista tiene dos claves. Cada paso lleva una sola; los parámetros van dentro del valor.

**`has do without on`.** Un bloque `do` necesita su `on`.

**`no cases under cases`.** No hay casos en la carpeta configurada. `cases.dir` en `lynkeus.config.json` dice dónde buscar.

**Un caso que cambia de usuario sigue mostrando datos del primero.** Entrar como otra persona con un enlace de dev-login, o iniciar sesión dos veces en el mismo caso, puede dejar en la app el estado del usuario anterior: pantallas en caché, ajustes guardados, un flujo a medio terminar. Empieza el caso con `app.relaunch` (el almacenamiento se conserva) o con el comando de reset de la propia app (`app.call: { command: reset }`) antes del enlace, y comprueba en pantalla el nombre del nuevo usuario antes de seguir.

**Un `app.swipe` pasa con la advertencia `changed nothing` y el paso siguiente falla.** La pantalla quedó idéntica después del arrastre: el dedo cayó sobre algo que no responde a ese gesto, como un slider con la perilla en otro lugar o un paginador que ya está en la última página. Agrega antes `app.dump: { points: true }`, fíjate dónde está la perilla y arrástrala con `from` y `to`.

**Los casos viven en otro repositorio.** `LYNKEUS_CONFIG` nombra un segundo archivo de configuración que se lee encima del de la app; las rutas bajo su clave `cases` son relativas a ese archivo.

## Siguientes pasos

- [Fixtures](/es/guides/fixtures/): preparar el backend para cada caso.
- [Reportes](/es/guides/reports/): guardar la ejecución y compartirla.
- [Referencia del formato](/es/reference/case-format/): cada verbo con todos sus parámetros.
