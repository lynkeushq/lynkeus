---
title: Agentes de IA
description: Cómo dejar que un agente de IA maneje la app con lynkeus mcp, qué herramientas recibe, cómo lee una pantalla y qué instrucciones darle para que no gaste su contexto.
---

Un agente de IA que prueba una app a partir de capturas de pantalla trabaja a ciegas y caro: cada imagen cuesta miles de tokens y solo le permite suponer dónde está el botón. Lynkeus le da otra cosa: la pantalla como una lista de hechos. Qué ruta está abierta, qué elementos hay, cuáles se pueden tocar y cuáles están cubiertos. Con eso el modelo decide el siguiente paso a partir de datos y no de píxeles.

El puente es MCP (Model Context Protocol), el protocolo con el que un cliente como Claude Code o Cursor le ofrece herramientas a un modelo. `lynkeus mcp` sirve los comandos de Lynkeus como herramientas MCP. Esta guía es para quien configura ese agente: cómo conectarlo, qué recibe y qué conviene escribir en sus instrucciones.

## Antes de empezar

- Una app de React Native, sin framework o con Expo, que puedas compilar y abrir en un simulador o un emulador. (En esta página, "el agente" a secas es el de IA; el de Lynkeus es `lynkeus-agent`.)
- Un cliente de IA que admita servidores MCP por entrada y salida estándar.

:::note[Desde 0.4.0]
El servidor configura la app por su cuenta (`init`, `status`) y corre casos (`case_run`). Con una versión anterior, instala el agente como explica [Instalación](/es/getting-started/installation-react-native/), define `LYNKEUS_TOKEN` en el entorno con el que el cliente arranca el servidor y corre los casos desde una terminal.
:::

## 1. Conecta el servidor

`lynkeus mcp` es un servidor por entrada y salida estándar: el cliente lo arranca como proceso hijo y le habla por ahí. No lo ejecutes a mano. En Claude Code, desde la carpeta de la app:

```bash
claude mcp add lynkeus -- npx -y lynkeus mcp
```

En Cursor, en `.cursor/mcp.json`:

```json
{ "mcpServers": { "lynkeus": { "command": "npx", "args": ["-y", "lynkeus", "mcp"] } } }
```

El servidor trabaja en la carpeta donde lo arranca el cliente, o en la que indique `--root <carpeta>`. Para que el agente pueda subir corridas a lynkeus.io, agrega al entorno del servidor `LYNKEUS_REPORTS_KEY` con una API key de tu organización (`-e LYNKEUS_REPORTS_KEY=lk_…` en Claude Code); la página de API keys muestra la línea con la key ya puesta.

Deberías ver las herramientas de Lynkeus en la lista de tu cliente.

## 2. Pídele que configure Lynkeus

Con palabras comunes:

```text
Configura lynkeus en esta app.
```

Al conectarse, el servidor le explica al modelo el orden a seguir. El agente llama a `status`, que lista lo que el proyecto tiene y qué arregla cada pieza que falta, y después a `init`, que instala `lynkeus-agent`, lo monta en el punto de entrada de la app y crea el token del proyecto en `.lynkeus/token` (fuera de git). Nadie define variables: el bundle de la app, la CLI y el servidor leen ese archivo. De paso deja el [skill de Lynkeus](#el-skill-de-lynkeus) en `.claude/skills/lynkeus` y dos [subagentes](#subagentes-para-el-trabajo-de-rutina) en `.claude/agents`.

El agente de Lynkeus tiene código nativo, así que hay que compilar la app de nuevo. Para eso está la herramienta `setup`, que lo hace todo en una sola llamada: corre `init` si hace falta y, por cada plataforma, elige el dispositivo, levanta Metro si no está corriendo (con su propio log), compila con el comando del proyecto (`npx expo run:ios --no-bundler`, `npx react-native run-android --no-packager`), abre la app, espera a que se conecte y al final llama a `status`. Contesta con una línea por paso; los logs de la compilación y de Metro, y lo que dijeron `init` y `status`, quedan en `.lynkeus/runs/setup`. Si un paso falla, trae las últimas líneas del log que lo explican y la ruta del archivo. Después de arreglar algo se puede volver a llamar: lo que ya estaba hecho se anuncia y se salta, y un build que ya está instalado se abre sin volver a compilarlo (`rebuild` lo compila de nuevo). En una app de React Native sin Expo, antes de compilar para iOS `setup` instala los CocoaPods si falta `ios/Pods` o `Podfile.lock`, si no coinciden entre sí o si no incluyen un módulo nativo del que depende la app, como el agente que acaba de agregar `init`. Usa `bundle exec pod install` si el proyecto tiene Gemfile y, si no, `pod install`. En un simulador, `setup` abre él mismo los builds de desarrollo con expo-dev-client, apuntando a su Metro, y hace lo mismo cuando el build se instala pero falla el paso de Expo que lo abre, algo que pasa si hay otro simulador encendido.

Las plataformas salen del argumento `platform`, o de los `ios` y `android` de `cases.targets`, o de lo que compila la app. El dispositivo es un simulador encendido o un emulador o teléfono conectado; si no hay ninguno, `setup` enciende solo el que nombra el proyecto (`device` para un simulador, `avd` para un emulador, en `lynkeus.config.json`) y lo avisa, para que el agente lo apague al terminar. Nunca borra un dispositivo. Mientras compila, informa el progreso a los clientes que lo piden.

Para correr sin simulador, pídele que la prepare en modo headless: `headless_init` instala jest, Testing Library y `lynkeus-headless` y escribe el punto de entrada, `headless_doctor` nombra los módulos nativos que falten simular, y los casos corren en Node con `case_run` y `host`. El backend de la app tiene que ser local; `apiUrl` en `lynkeus.config.json` se lo indica al host.

Con la app conectada todavía faltan cosas que cambian en cada proyecto: qué backend usar, de dónde salen los datos de prueba, cómo entra un usuario. Para eso el agente tiene `setup_guide`, una guía por pasos. En cada uno primero mira lo que hay en el repositorio, después te pregunta lo que solo tú sabes y te presenta las opciones con lo que cuesta cada una. Lynkeus no elige por ti, y un paso se cierra cuando se comprueba que funciona. Lo que respondas queda en `lynkeus.config.json` y sirve para la próxima sesión. Los pasos están en [`lynkeus setup guide`](/es/reference/cli/#lynkeus-setup-guide).

## 3. Pídele un test

```text
Escribe un test para la pantalla de inicio de sesión, córrelo y sube la corrida.
```

La primera vez el agente llama a `case_init`, que escribe un caso de ejemplo y la referencia del formato. Después lleva la app a la pantalla con `press`, `type` y `wait`, escribe el caso como archivo markdown y lo corre con `case_run`. Un caso que falla vuelve con la pantalla donde falló y el motivo, para que el agente corrija el caso o reporte el error de la app. Con `push`, la corrida sube a lynkeus.io y el agente tiene la dirección del reporte apenas arranca: no hace falta esperar al final, porque el reporte se va completando caso por caso.

Hay dos atajos para no escribir el caso desde cero. `case_here` arma uno con lo que la app muestra en ese momento, con verificaciones que ya pasan. `case_new` arma el borrador para otra pantalla: los toques para llegar (si otro caso ya llega ahí, sus mismos pasos, con el nombre de ese caso, así el agente no vuelve a buscar a mano una navegación que ya existe), la preparación del backend que ofrece el servidor de fixtures y las verificaciones que quedan por escribir. Para saber qué puede preparar ese servidor, el agente llama a `fixtures_describe`.

Si el caso es largo, conviene partirlo. La referencia que escribe `case_init` le enseña al agente a abrir cada parte de `steps` con un comentario numerado (`# 3 Un PIN equivocado`), con la misma numeración que la lista de `expected`. El reporte agrupa los pasos según esas secciones, y quien lo lee encuentra cada parte sin abrir el archivo.

Cuando el caso simula una respuesta con `app.mock`, esa petición aparece marcada `(mocked)` en `requests`, en `trace` y en la evidencia de un fallo. El diagnóstico nunca culpa al backend por algo que inventó el propio caso, así que el agente no confunde su simulación con un error real del servidor.

### Suites largas

Si la suite tarda minutos, pídele que reparta el trabajo:

```text
Corre todos los casos en headless, de a tres, y avísame cómo va.
```

`case_run` acepta `jobs`, `ports` y `host_command`. Cada trabajo usa su propio host, y `host_command` levanta uno nuevo para cada caso. Correr en paralelo tiene una trampa: todos los casos comparten el mismo backend. Un caso que cambia algo que ven todos los demás, como un feature flag global, tiene que declarar `exclusive: true` en su frontmatter; así corre solo, sin otros casos al mismo tiempo.

Con `host`, si el host headless se cae a mitad de un caso, o si su memoria pasa del porcentaje que indica `host_heap`, la corrida lo vuelve a levantar antes del caso siguiente. Una caída hace fallar ese caso y no todos los que vienen después.

Un caso está listo cuando pasa en los destinos de tu proyecto: la lista `cases.targets` de `lynkeus.config.json`, o la que el caso trae en su encabezado con `targets:`. El agente lo comprueba con un solo `case_run` con `on: targets`, que corre cada caso a la vez en sus destinos, solo en esos, y contesta con una línea por caso y por destino. Si a la máquina le falta un destino declarado, lo nombra con el motivo y la comprobación queda incompleta. Si el proyecto no tiene destinos declarados, el agente te pregunta cuáles importan; `status` sugiere una lista a partir de lo que hay en la máquina. `on: all` sigue disponible para correr en todo lo que tenga la máquina, si se lo pides.

Mientras tanto, `case_status` responde en qué va la corrida: cuántos casos terminaron y cuántos fallaron, qué está corriendo cada trabajo y en qué sección del caso, y cuánto falta. Lo puede llamar el agente, o una persona desde otra terminal con `npx lynkeus case status`. Si el cliente manda un progress token junto con `case_run` o `evidence`, recibe además una notificación de progreso de MCP por cada cosa que hace la corrida: cuando arranca un caso (con su intento) y cuando termina (con el resultado, lo que tardó y cuántos casos lleva ese destino, por ejemplo `2/10 done`), y cuando empieza y termina cada paso (`step 3/6`, el paso y su tiempo). Si la corrida usa varios destinos, cada línea empieza con el suyo, por ejemplo `[fastsim:ios] sign-in · step 4/6 ✅ app.press #login-submit · 117 ms`, y así se pueden leer intercaladas. El cliente las muestra en su interfaz; no entran en el contexto del modelo, y la respuesta de la herramienta sigue igual de corta. Mientras un paso tarda mucho, la línea de estado de la corrida se repite por lo menos cada 20 segundos, así el cliente no abandona una llamada que sigue trabajando. `setup` avisa de la misma manera cada uno de sus pasos y las líneas del build. Por MCP, una corrida se detiene a los `budget` segundos (1500 si el agente no pasa otro valor; `0` la deja sin límite): la respuesta incluye lo que llegó a correr y nombra los casos que quedaron afuera, para correrlos en otra llamada. Si el cliente cancela la llamada, la corrida para como con `case_stop`: no empieza ningún paso más, se detienen los hosts que levantó y se corta el comando de un `exec` en curso. Un paso que se pasa de su propio `timeoutMs` por más de 30 segundos (o de 180 segundos si no lo declara, valor que cambia `cases.stepCeilingMs`) falla por trabado y no deja la corrida colgada.

### Pídele ver la app en un estado

No todo lo que le pidas es un test. Para «ábreme la app con un usuario de Argentina que tenga saldo» no hace falta un caso ni un reporte. El agente levanta Lynkeus FastSim con ventana (`fastsim_start` con `window`), busca con `fixtures_describe` los comandos de datos del proyecto y los ejecuta con `steps`, junto con el macro de inicio de sesión. La app queda abierta en ese estado: puedes usarla con el mouse o seguir pidiéndole al agente que toque y escriba.

Para que esto funcione, el proyecto tiene que estar preparado: `backend` en `lynkeus.config.json` dice cómo se levanta el backend, y los fixtures describen qué crea cada comando. `setup_guide` te dice si ya lo está. Si falta algo, es un trabajo de una sola vez para alguien de ingeniería del proyecto.

Si lo que quieres es quedarte en la última pantalla de un caso que ya existe, pídele ese caso con `leave_open`. Con `shot` te devuelve una imagen de esa pantalla, y con `pace` va más despacio para que puedas seguirlo.

## 4. Elige cuántas herramientas servir

Cada herramienta que ofreces le cuesta tokens al modelo en cada turno, la use o no. Por eso hay dos tamaños:

| Comando | Herramientas | Costo aproximado por turno |
|---|---|---|
| `lynkeus mcp` | 43 | 14 600 tokens |
| `lynkeus mcp --full` | las 70 | 17 800 tokens |

Empieza con el conjunto básico. Agrega `--full` solo para un agente cuyo trabajo sea tomar snapshots o medir el rendimiento.

Las herramientas básicas son:

| Herramienta | Qué hace |
|---|---|
| `status` | Qué tiene el proyecto de Lynkeus y qué falta, cada cosa con su arreglo, y si hay una app conectada. |
| `setup` | Conecta la app de una vez: `init`, el dispositivo, Metro, la compilación de desarrollo, el arranque, la espera hasta que se conecta y `status`. Una línea por paso; los logs, en `.lynkeus/runs/setup`. |
| `setup_guide` | Guía la configuración por pasos: qué hay en el proyecto, qué preguntarte, qué opciones tienes y a qué costo, y cómo se comprueba cada paso. |
| `init` | Instala el agente de Lynkeus, lo monta y crea el token del proyecto. |
| `headless_init` | Prepara la app para correr en Node, sin simulador. También una app con Expo Router. |
| `headless_doctor` | Lista los módulos nativos que la app usa y que nada simula todavía, y puede escribir stubs para ellos. |
| `fastsim_install` | Instala Lynkeus FastSim para esta máquina y una plataforma (`ios` o `android`), en una organización que lo tiene habilitado. Ver [Correr casos en Lynkeus FastSim](/es/guides/fastsim/). |
| `fastsim_start`, `fastsim_stop` | Arrancan Lynkeus FastSim con un bundle de la app y le conectan el servidor, para que `screen`, `press` y `type` recorran la app en FastSim antes de escribir un caso; y lo detienen. |
| `case_init` | Escribe un caso de ejemplo y la referencia del formato. |
| `case_run` | Corre casos, de a uno o en paralelo. Uno que pasa ocupa una línea; uno que falla vuelve con su paso, su pantalla y su motivo (con `verbose`, completo). Con `on: targets` y `brief`, una suite en varios destinos devuelve solo lo que no pasó, con las primeras líneas de la pantalla donde falló cada caso, y el conteo de cada destino. |
| `evidence` | Corre casos con una captura por paso, un video por caso y `report.html`, y responde solo con la ruta del reporte, el resultado de cada caso en cada destino y las capturas sospechosas (una acción que no cambió la pantalla, una vista del sistema delante de la app). |
| `case_status` | En qué va una corrida: casos terminados, qué corre cada trabajo y en qué sección, cuánto falta. |
| `case_stop` | Detiene una corrida en marcha y apaga los hosts que arrancó. |
| `case_here` | Arma un caso con la pantalla que la app muestra ahora, con verificaciones que ya pasan. |
| `case_new` | Arma el borrador de un caso para una pantalla: cómo llegar (el camino de un caso que ya llega, si lo hay), qué preparar, qué falta verificar. |
| `case_coverage` | A qué pantallas llegan los casos, a cuáles ninguno, cuáles nombra un caso aunque la app ya no las tenga, y qué pasos repiten varios casos y convendría reunir en una macro. Si la cobertura es baja, termina con las pantallas que conviene cubrir después, de la más barata a la más cara. Cuando le piden cubrir una app, el agente la alterna con escribir casos hasta que solo quedan pantallas que necesitan datos que no puede generar. |
| `ci_setup` | Propone cómo correr los casos en CI en cada pull request y, cuando aceptas, escribe el flujo de GitHub que deja un comentario con los resultados. Mira [Ejecutar en CI](/es/guides/ci/#deja-que-ci-setup-escriba-el-flujo). |
| `guide` con `capabilities` | Qué hace Lynkeus, con qué herramienta y qué necesita, para cuando preguntas «¿puede…?». |
| `smoke` | Abre cada pantalla que no pide parámetros y dice cuáles tienen problemas. |
| `record` | Te mira usar la app en un simulador, un emulador o un Lynkeus FastSim cuyo kit registra toques (`start` y después `stop`) y arma el borrador de un caso con lo que hiciste. |
| `case_impact` | Qué casos alcanza el cambio de una rama, para correr solo esos. |
| `reports` | Configura la subida a lynkeus.io (`setup`: la configuración y un archivo vacío donde pegas la clave), sube una carpeta de ejecución y lee los reportes del proyecto (`list`, `history`, `flaky`). La clave nunca pasa por el agente. Mira [reportes](/es/guides/reports/#con-un-agente-de-ia). |
| `report_html` | Rehace el `report.html` de una corrida; si se lo pides, con las capturas adentro. |
| `cloud` | Le consulta a lynkeus.io las tendencias del proyecto o un reporte ya subido. |
| `fixtures_describe` | Qué puede preparar y leer el servidor de fixtures del proyecto, con los parámetros de cada comando. |
| `fixtures_check` | Si el servidor de fixtures cumple el protocolo. |
| `screen` | Lee la pantalla: ruta y elementos. |
| `press` | Toca un elemento. |
| `type` | Escribe en un campo. |
| `swipe` | Arrastra el dedo por la pantalla o sobre un elemento. |
| `back` | Cierra lo que esté abierto encima o vuelve a la pantalla anterior. |
| `wait` | Espera una ruta o un elemento. |
| `why` | Explica por qué falló lo último. |
| `call` | Ejecuta un comando que la app registró con `qa.register`. |
| `mock` | Responde una petición en lugar del servidor, cambia su respuesta o la retiene. |
| `os_notification`, `os_appstate`, `os_language` | Abren la app desde una notificación, la mandan al fondo y la traen de vuelta, le cambian el idioma. |
| `os_deeplink` | Abre una URL en la app, como se la entregaría el sistema. |
| `map_show` | Según el código, para una o varias pantallas: qué botones tienen, a dónde lleva cada uno, qué lo habilita o lo muestra, y desde dónde se abre la pantalla. |
| `map_plan` | Indicaciones para ir de una ruta a otra. |
| `crawl` | Recorre la pantalla actual: toca cada control y anota a dónde lleva. Por MCP es corto: un nivel y 12 toques. |
| `guide` | Una sección del [skill de Lynkeus](#el-skill-de-lynkeus), o la lista de secciones de un tema, para un cliente que no carga skills. |

Si `lynkeus.config.json` declara `language` o `locale`, aparece una más, `app_locale`, que le dice al modelo en qué idioma están las pantallas antes de que empiece a adivinar.

### El mapa no se arma a mano

`map_show`, `map_plan`, `case_new` y `case_coverage` responden con el mapa de la app, `.lynkeus/graph.json`, y ninguna herramienta te pide construirlo. La primera que lo necesita lee el código y lo escribe; las siguientes miran si algún archivo del código cambió desde entonces y, si cambió, lo leen de nuevo. Esa revisión solo compara fechas de archivos, así que no se nota.

El código no cuenta todos los caminos: algunos aparecen recién cuando alguien toca la app. Lynkeus los junta mientras se usa. Cada `press` del agente y cada toque de un `case_run` que lleva a otra pantalla, o abre o cierra una hoja, queda guardado como un paso que `map_plan` usa la próxima vez, sin pedirle nada más a la app.

Si aun así `map_plan` o `case_new` no saben llegar a una pantalla, lo barato es un `crawl` desde la pantalla más cercana. Por MCP se detiene tras un nivel y 12 toques y contesta en pocas líneas: qué pantallas encontró, qué pasos nuevos aprendió y qué falló. Si se le acaba el presupuesto, otra llamada sigue donde quedó; con `max` o `depth` recorre más.

## 5. Enséñale a leer una pantalla

Esto es lo que recibe el modelo cuando llama a `screen`:

```text
Settings.Main (Tabs > Settings.Main) +overlay#account-sheet · 12 hidden: 12 behind-overlay
4 button #close-sheet "Close"
5 button #delete-account-button "Delete account" ~disabled
6 text "Are you sure?"
7 button #slide-to-confirm ~inert
```

- El encabezado trae la ruta, el camino de navegadores y la capa que está encima, si la hay.
- Lo que la plataforma no está presentando (otra pestaña, la pantalla bajo una hoja) no se lista: solo se cuenta. No se puede tocar, así que al modelo no le sirve.
- Hay un elemento por línea: índice, tipo, `#testId`, texto y estado. `~disabled` no responde, `~covered` tiene algo dibujado encima, `~inert` se lee pero no se toca.
- No hay coordenadas. El modelo señala los controles por `#testId`.
- Un ícono dentro de un botón es parte del botón y no se lista aparte.

Una pantalla promedio ocupa unos 250 tokens. La salida en JSON es varias veces más grande y no agrega nada que un modelo necesite: es para programas.

## 6. Dale instrucciones

El modelo conoce las herramientas por su descripción, pero no sabe cuál es la forma barata de usarlas. Unas pocas reglas en sus instrucciones de sistema le ahorran la mayor parte de los errores. Este texto sirve de punto de partida:

```md
Pruebas una app de React Native a través de las herramientas de lynkeus.

- Antes de explorar una pantalla, llama a map_show con su ruta: te dice qué
  botones tiene y a dónde llevan, sin abrirla.
- Para ir de una pantalla a otra, pide el camino con map_plan (from, to) y
  sigue esos toques. No pruebes botones al azar.
- Si map_plan no conoce el camino, llama a crawl desde la pantalla más
  cercana antes de explorar a mano.
- Señala los controles por #testId. Usa el texto solo si no hay testId.
- Cuando una fila repite un control, acota con "in" (el texto de esa fila)
  o con "nth".
- Si lo que buscas está más abajo en una lista, usa wait con "scroll".
- Si un campo actúa con la tecla de retorno, usa type con "submit".
- Cuando algo falle, llama a why. No vuelvas a leer la pantalla: cuesta lo
  mismo y dice menos.
```

### Por qué `why` y no otro `screen`

Es la regla que más rinde. En una sola respuesta, `why` dice si el objetivo está cubierto, oculto tras una capa, deshabilitado o si no existe (y cuál es el parecido más cercano); si la sesión se perdió, si el backend falló o limitó las peticiones, si todavía hay peticiones en curso o si no se hizo ninguna; si una respuesta llegó con 2xx pero la app registró un error en consola justo después (un cuerpo con otra forma que la que la app espera); y si el navegador murió. Un modelo que relee la pantalla tras un fallo gasta lo mismo y tiene que deducir todo eso por su cuenta.

Además, cuando una herramienta falla, la respuesta de error ya trae ese diagnóstico adjunto, bajo `why:`.

## El skill de Lynkeus

Lo que el servidor le dice al modelo al conectarse es corto a propósito. El cliente lo vuelve a leer en cada llamada, así que cada línea de más se paga muchas veces en una misma sesión. Todo lo demás que un agente necesita para escribir buenos casos vive en el skill de Lynkeus, que no cuesta nada hasta que una tarea lo pide. Ahí están el formato de los casos y cómo se comparan los textos, las macros y los bloques `on:`, `app.relaunch`, dónde corre cada caso y cómo repartir una suite en paralelo, la evidencia y cómo compartir una corrida, la integración continua y las corridas que se repiten idénticas.

`lynkeus init` lo instala en `.claude/skills/lynkeus` y lo menciona en lo que imprime. Súmalo al repositorio: así lo tiene cualquiera que trabaje en la app. Claude Code y los demás clientes compatibles con Agent Skills guardan en contexto solo la descripción del skill, que es una línea, hasta que una tarea lo necesita.

Cada tema está partido en secciones cortas, un archivo por sección, de unos cientos de bytes hasta 1,4 KB como mucho: `cases/mocks.md`, `targets/fastsim.md`, `troubleshooting/press.md`. `SKILL.md` las ordena por tema. Tanto el skill como las instrucciones del servidor le piden al modelo que abra una sección cuando la tarea llega a ella y no antes. El motivo es el costo: todo lo que entra a la conversación se vuelve a pagar en cada llamada siguiente. Un tema leído entero al empezar sigue ocupando lugar en cada llamada de la sesión, aunque el agente no vuelva a usarlo.

Si no lo quieres, usa `lynkeus init --no-skill`, que deja fuera también los subagentes; `LYNKEUS_NO_SKILL=1` hace lo mismo para cualquier `init`. Para pasar el skill y los subagentes a la versión de la CLI que tienes, `lynkeus skill install`. Lynkeus anota en `.lynkeus-skill.json` y en `.claude/agents/.lynkeus-agents.json` qué archivos escribió; si cambiaste alguno, no pisa esa parte y te dice cuál. Con `--force` la reemplaza igual.

Los clientes que no cargan skills tienen el mismo texto en la herramienta `guide`. Sin argumentos devuelve el índice. Con `topic` (`cases`, `coverage` para [cubrir toda la app](/es/guides/covering-an-app/), `targets`, `evidence`, `ci`, `determinism` o `troubleshooting`) devuelve la lista de secciones de ese tema, una línea por sección. Con `topic` y `section` devuelve solo esa sección: `topic: "targets"`, `section: "headless"`. En una terminal, `npx lynkeus guide targets headless` muestra lo mismo.

### Subagentes para el trabajo de rutina

Buena parte de una sesión es mecánica: conectar la app, ver dónde pueden correr los casos, correr la suite, juntar la evidencia. Para eso `lynkeus init` deja, junto al skill, dos subagentes de Claude Code en `.claude/agents`:

- `lynkeus-setup` llama a `status` y a `init`, compila la app y arranca Metro hasta que la app se conecta, y resume en pocas líneas dónde pueden correr los casos. Usa las herramientas de Lynkeus, Bash y Read.
- `lynkeus-runner` corre casos o la suite en los destinos del proyecto y devuelve los totales y una línea por cada fallo. No toca casos ni código. Usa las herramientas de Lynkeus y Read.

Los dos declaran `model: sonnet`, así que la rutina corre en un modelo más chico que el que escribe los casos. Pero el ahorro mayor está en el contexto: los logs de compilación, las pantallas y la salida de las corridas se quedan en el subagente, y la conversación principal recibe solo el resumen. Puedes cambiar el modelo o las herramientas en esos archivos; a partir de ahí Lynkeus no los toca.

Las herramientas figuran como `mcp__lynkeus__*`, lo que supone que agregaste el servidor con el nombre `lynkeus`, como en el [paso 1](#1-conecta-el-servidor). Si usaste otro nombre, corrige la línea `tools` de los dos archivos.

Ojo: los clientes leen estos archivos al empezar la sesión, así que los subagentes que `init` escribe a mitad de una sesión recién existen en la siguiente. Tampoco hacen falta: las instrucciones del servidor le piden a cualquier cliente (Claude Code, Codex, Gemini, Kimi, Qwen u otro) que use los trabajos de una sola llamada (`setup`, `case_run` con `on: targets` y `brief`, `evidence`) en lugar de compilar y manejar dispositivos desde su terminal, y que, si puede correr una tarea en un contexto aparte, le pase esos trabajos y se quede solo con los resúmenes. La salida larga de cada trabajo queda en archivos que el agente abre solo si la respuesta le indica uno.

## Un ciclo completo: revisar un pull request

Con estas piezas, un agente puede hacerse cargo de la verificación de una rama:

1. Llama a `case_impact` con `base: main`. Esa herramienta mira qué pantallas toca el diff y qué cubre cada caso, y devuelve dos listas: los casos que hay que correr y las pantallas alcanzadas que ningún caso cubre.
2. Corre esos casos con `case_run`. Por cada fallo, llama a `why`.
3. Arregla el caso si la app cambió a propósito, o el código si no.
4. Para cada pantalla sin cobertura, escribe un caso nuevo; `case_new` le da el borrador.
5. Deja en el pull request el arreglo, los casos y las pantallas que registró la ejecución (con `LYNKEUS_RECORD_SCREENS=1`). Quien revisa lee un solo diff en lugar de buscar.

Todo eso está en el conjunto básico; no hace falta `--full`.

## Sin MCP: una sesión

Un agente que tiene terminal pero no MCP, o un script propio, puede usar `lynkeus session`. Mantiene una conexión abierta, lee un arreglo JSON por línea y responde un objeto JSON por línea:

```bash
printf '%s\n' '["press","#next-button"]' '["wait","Settings.Main"]' '["screen"]' | npx lynkeus session
```

Cada paso cuesta unos 50 ms, contra cerca de 1,5 s de un comando suelto. Cuando un paso falla, la respuesta trae `why` junto al error.

Tanto la sesión como el servidor MCP pueden tener conectadas varias apps a la vez: un build de iOS, uno de Android y, después de `fastsim start`, un host de FastSim en un puerto aparte. Por eso cada respuesta sobre la app empieza indicando cuál contestó: `[iOS Simulator]`, `[Android emulator]`, `[FastSim iOS]`, `[FastSim Android]` o `[headless]`. En la sesión, además, la respuesta JSON trae ese valor en `lane`.

## Leer los reportes desde un agente

Lo anterior es un agente que maneja la app; con su herramienta `reports` y la clave del proyecto, también lista reportes, la historia de un caso y los casos intermitentes. Hay otro uso, independiente: un agente que lee ejecuciones enteras. El servicio de reportes ofrece su propio servidor MCP, solo de lectura, en `https://lynkeus.io/mcp`. Sus herramientas son `list_runs`, `get_run`, `get_case`, `get_step`, `get_frame`, `case_history` y `flaky_cases`. `get_case` dice qué prueba el caso y qué espera, y por cada paso los eventos de analítica que disparó, con el servicio al que fue cada uno (distinguiendo los de la app de los del backend), y las peticiones que mandó la app. `get_step` trae un paso completo: cada evento con sus propiedades, y cada petición con sus encabezados y cuerpos y lo que volvió, con los secretos ya ocultos. `get_frame` devuelve como imagen la pantalla que dejó un paso, por defecto el que falló, para que el cliente vea qué mostraba la app. Una ejecución guarda capturas cuando se hizo con `--screenshots`. Está descrito en [reportes](/es/guides/reports/).

## Límites y cuidados

- **Solo builds de depuración.** El agente de Lynkeus no existe en un build de producción. Un agente de IA no puede manejar la app que tienen tus usuarios.
- **`nav` no es un usuario.** Con `--full`, el modelo puede saltar a cualquier ruta. Sirve para llegar rápido al punto de partida; un recorrido que se quiere validar debe hacerse con toques.
- **Cuidado con el backend real.** Un modelo toca lo que le parece razonable. Apunta la app a un backend de pruebas, no a uno con cuentas reales.
- **Elementos del sistema.** Lo que dibuja el sistema operativo y no React Native, como la barra de pestañas nativa de la plantilla más reciente de Expo, no aparece en `screen`.

## Problemas frecuentes

**El cliente no muestra herramientas.** El servidor no arrancó. Ejecuta `npx lynkeus mcp --root /ruta/a/tu/app` a mano para ver el error; lo habitual es una ruta equivocada.

**Todas las herramientas agotan el tiempo.** El servidor arrancó, pero la app no se conectó. Pídele al agente que llame a `status`: dice qué pieza falta. Lo habitual es que la app no esté abierta, que no sea un build de depuración, o que su bundle no tenga el token: después de que `init` lo creó, hay que reiniciar Metro con `--reset-cache`. `setup` ya arranca Metro con la caché limpia, y si encuentra uno que no levantó él, se detiene y lo dice. El token es el de `.lynkeus/token`, salvo que el entorno del servidor defina `LYNKEUS_TOKEN`.

**`map_plan` no devuelve indicaciones.** Ese camino no está escrito en el código de forma que se pueda leer. Haz que el agente llame a `crawl` desde la pantalla de partida, o desde una cerca del destino, y que vuelva a pedir el camino.

**El modelo insiste con un texto que no coincide.** Una palabra dentro de un párrafo no es un objetivo. Indícale que use `#testId`, y agrega `testID` a los controles que no lo tengan.

## Siguientes pasos

- [Manejar la app](/es/guides/driving-the-app/): los mismos comandos, a mano.
- [Referencia de la CLI](/es/reference/cli/): los 70 comandos que sirve `--full`.
- [Seguridad](/es/security/): qué expone el agente y por qué solo en depuración.
