---
title: Configuración
description: Todas las claves de lynkeus.config.json, con su tipo, su valor por defecto y lo que hacen.
---

`lynkeus.config.json` guarda lo que de otro modo repetirías en cada invocación: qué simulador usar, dónde están los casos, cómo se prepara el backend. También es el lugar donde le dices a Lynkeus lo que solo tú sabes de tu producto, como qué botones nunca debe pulsar un recorrido automático.

El archivo es opcional y todas sus claves también. Esta página las describe una por una.

## Dónde va y cómo se lee

El archivo va en la carpeta de la app, que es la carpeta actual o la que indiques con `--root`.

Cuando el mismo valor se puede dar de varias maneras, el orden de prioridad es siempre el mismo: la opción de la línea de comandos gana sobre la variable de entorno, y la variable de entorno gana sobre el archivo.

Si el archivo existe pero no es JSON válido, el comando falla y el mensaje empieza con la ruta del archivo.

### Un segundo archivo con `LYNKEUS_CONFIG`

Los casos y los fixtures suelen vivir en un repositorio propio, separado del de la app. Para eso, la variable `LYNKEUS_CONFIG` nombra un segundo archivo de configuración que se lee encima del de la app.

```bash
LYNKEUS_CONFIG=../qa-suite/lynkeus.config.json npx lynkeus case run
```

Dos cosas a tener en cuenta:

- Las claves del segundo archivo reemplazan enteras a las del primero. Si los dos declaran `cases`, vale solo el `cases` del segundo; no se combinan clave por clave.
- Las rutas dentro de `cases` son relativas al archivo que las declara, no a la carpeta de la app.

## Un archivo completo

Este ejemplo usa todas las claves. En un proyecto real casi nunca hacen falta todas.

```json title="lynkeus.config.json"
{
  "port": 8123,
  "device": "iPhone 16",
  "app": "com.example.myapp",
  "attachTimeout": 15000,

  "entry": "lynkeus.headless.tsx",
  "apiEnv": "EXPO_PUBLIC_API_URL",
  "strictMode": false,

  "language": "es",
  "locale": { "languageTag": "es-MX", "country": "MX" },

  "live": ["^countdown-", "^clock$"],
  "errorCopy": ["algo salió mal", "inténtalo de nuevo"],

  "report": { "project": "tienda", "push": { "evidence": true, "ci": true }, "afterPush": "keep" },

  "ci": {
    "backend": { "up": "docker compose up -d", "down": "docker compose down", "ready": "http://127.0.0.1:3000/health" },
    "hosts": { "count": 2 },
    "push": true,
    "run": ["--once"]
  },

  "lintBaseline": ".lynkeus/lint.json",
  "lint": {
    "i18nKeyPatterns": ["^[a-z]+(\\.[a-z0-9]+){2,}$"],
    "minTouchTarget": 44,
    "contrast": { "normal": 4.5, "large": 3, "ignore": ["^watermark$"] }
  },

  "crawl": {
    "never": ["delete-account", "^pay-", "cerrar sesión"],
    "close": ["^modal-close$"],
    "back": ["^header-back$"]
  },

  "cases": {
    "dir": "cases",
    "targets": ["fastsim:ios", "fastsim:android"],
    "start": "Home.Main",
    "flows": "flows",
    "fixtures": {
      "command": "node cases/fixtures.mjs",
      "cwd": ".",
      "env": { "RAILS_ENV": "test" },
      "timeoutMs": 120000
    },
    "inspect": "inspect",
    "refs": { "user": "user_id" },
    "macros": {
      "app.login": [
        { "app.call": { "command": "reset" } },
        { "app.deeplink": "myapp://dev-login?user={{param.as.user_id}}" },
        { "when": "wait", "do": { "app.wait": "{{param.wait}}" } }
      ]
    },
    "interruptions": [
      { "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }
    ],
    "nativeMocks": {
      "PaymentsSdk.presentSheet": { "result": { "status": "paid" } }
    }
  }
}
```

## Conexión y dispositivo

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `port` | número | `8123` | El puerto donde escucha el driver y al que se conecta la app. La variable `LYNKEUS_PORT` lo reemplaza. |
| `device` | texto | el primer simulador encendido | El UDID o el nombre del simulador. Un nombre parcial también sirve: `"iPhone 16"` encuentra `iPhone 16 Pro`. Lo reemplazan `--device` y `LYNKEUS_DEVICE`. |
| `avd` | texto | ninguno | El nombre del AVD del emulador Android que enciende [`lynkeus setup`](/es/reference/cli/#lynkeus-setup) cuando no hay ningún emulador ni teléfono conectado. `setup` no enciende un emulador que el proyecto no nombre, y un simulador solo si lo nombra `device`. |
| `app` | texto | ninguno | El bundle id (iOS) o application id (Android). Lo usan `launch`, `--launch` y los comandos del simulador. Lo reemplazan `--app` y `LYNKEUS_APP_ID`. |
| `attachTimeout` | número (ms) | `15000` | Cuánto esperar a que la app se conecte. Lo reemplazan `--attach-timeout` y `LYNKEUS_ATTACH_TIMEOUT_MS`. |

Si no nombras ningún dispositivo y no hay ningún simulador encendido, Lynkeus da por hecho que la app corre en un host sin pantalla y simplemente espera a que se conecte.

:::note
`port` en este archivo solo mueve al driver (el CLI) y al host sin pantalla que arranca `headless start`. Una app en un simulador o en un dispositivo se conecta al puerto que le pasaste al montar el agente, en la opción `port` de `auto()` o de `<Lynkeus>`. Si cambias uno, cambia el otro.
:::

## Compilación de desarrollo

[`lynkeus setup`](/es/reference/cli/#lynkeus-setup) compila la app con el CLI del proyecto, sin scheme ni variante: `npx expo run:ios`, `npx react-native run-android`. Eso no alcanza si la app se compila con un scheme como `AppDev`, una variante como `devDebug`, un script propio o variables de entorno que exporta ese script. Para esos casos está `build`:

| Clave | Tipo | Qué hace |
|---|---|---|
| `build.ios.scheme` | texto | El scheme de Xcode, por ejemplo `AppDev`. Va como `--scheme`. |
| `build.ios.configuration` | texto | La configuración de compilación, por ejemplo `Debug`. Expo la recibe como `--configuration`; el CLI de React Native, como `--mode`. |
| `build.android.variant` | texto | La variante: flavor más tipo de compilación, por ejemplo `devDebug`. Expo la recibe como `--variant`; el CLI de React Native, como `--mode`. |
| `build.ios.appId`, `build.android.appId` | texto | El bundle id o application id que instala esa compilación, si no es el de la app (un flavor con `applicationIdSuffix`). `setup` lo usa para buscarla y abrirla, y con el CLI de React Native lo pasa como `--appId`. |
| `build.android.reverse` | lista de números | Puertos de esta máquina que la app de Android usa como su propio `localhost`, por ejemplo `[3000]` para un backend de desarrollo. `setup` y cada conexión con la app corren `adb reverse tcp:<puerto> tcp:<puerto>` para cada uno, igual que hacen con Metro y el driver. También se reenvía el puerto de `apiUrl` o de `ci.backend.ready` si apuntan a `localhost`. Si en Android falla una espera de petición y la app había mandado algo a un puerto de `localhost` que nadie reenvió, el error nombra el puerto y esta clave. |
| `build.ios.command`, `build.android.command` | texto | El comando del proyecto que compila, instala y abre la app, en lugar de los de arriba. Corre en una shell, en la carpeta de la app, con `LYNKEUS_DEVICE_ID` apuntando al dispositivo que eligió `setup` (el UDID del simulador o el serial de `adb`). |
| `build.env` | objeto | Variables de entorno para la compilación y para Metro, las mismas que exporta el script del proyecto. Lynkeus también se las pasa a cada paquete de FastSim que arma y al host headless, por encima de las de la terminal, para que la app use la misma dirección de backend en todos los targets. Si un paquete de FastSim se armó con otros valores, se rehace antes de correr. |

```json
"build": {
  "ios": { "scheme": "AppDev", "configuration": "Debug" },
  "android": { "variant": "devDebug", "appId": "com.example.app.dev" },
  "env": { "APP_ENV": "development" }
}
```

Si cambias `build`, `setup` vuelve a compilar. Y si una compilación falla en una app con varios schemes compartidos (en `xcshareddata/xcschemes` dentro de `ios/*.xcodeproj` o `*.xcworkspace`) o varios product flavors (los candidatos que lista Gradle, o `productFlavors` en `android/app/build.gradle`), la respuesta los enumera con la clave que hay que poner, y menciona los scripts del proyecto que corren la compilación como alternativa.

## LogBox

| Clave | Tipo | Por defecto | Para qué sirve |
|---|---|---|---|
| `logbox` | `"dismiss"` | ninguno | Qué hace una corrida con el LogBox de React Native en un build de desarrollo. |

Sin esta clave, si el LogBox tapa la app, el fallo que provoca lo nombra y cita el error que muestra. Lo mismo hacen el listado de `screen` y el problema que anota un recorrido. Ese error viene de la app, así que muchas veces vale la pena reportarlo.

Con `"logbox": "dismiss"`, el agente cierra el LogBox cada vez que aparece mientras Lynkeus maneja la app, sea con `case run`, `smoke`, `crawl` o con `screen`, `press` y el resto de los comandos de una sesión. Como la app olvida el ajuste al relanzarse, Lynkeus lo vuelve a pedir cada vez que se conecta. Así ni la barra de avisos ni el inspector a pantalla completa tapan un toque. Los errores no se pierden: cada uno queda entre los avisos del caso, entre los problemas del toque que lo provocó en un recorrido, o entre los problemas de la ruta que smoke tenía abierta (ahí solo los errores, no las advertencias). Los builds de release no tienen LogBox, así que en Lynkeus FastSim y en el host sin pantalla la clave no cambia nada.

## Host sin pantalla

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `entry` | texto | `lynkeus.headless.tsx`, salvo que ya exista `qa/headless.tsx` o `<cases.dir>/headless.tsx` | El archivo de entrada del host sin pantalla. Lo reemplaza `--entry`. |
| `apiEnv` | texto | se detecta | La variable de entorno de la que la app lee la dirección de su API. Lynkeus la encuentra leyendo el código; fíjala solo para cambiar lo que encontró. Si la app no lee ninguna, no se supone ninguna. Lo reemplaza `--api-env`. |
| `apiUrl` | texto | ninguno | El backend local que `headless start` le pasa a la app en la variable de `apiEnv` cuando ni el entorno ni `build.env` la definen. Los paquetes de FastSim que arma Lynkeus la reciben igual. Sirve cuando un agente de IA arranca el host por MCP, porque no puede exportar variables. Desde 0.4.0. |
| `strictMode` | booleano | `false` | Conserva `React.StrictMode` en el host. Está apagado por defecto porque producción no lo tiene, y sus renders dobles duplican cada petición, cada commit y cada milisegundo que el host mide. |
| `live` | lista de textos | ninguno | Expresiones regulares para los `testID` de controles cuyo contenido cambia solo: un reloj, una cuenta regresiva. Su texto deja de contar como commit. Sin esto, `idle` agotaría todo su tiempo de espera en cada pantalla que muestre uno. |

Las expresiones de `live` se unen en una sola y distinguen mayúsculas de minúsculas.

## Servidores permitidos (`network`)

FastSim solo se conecta con tu máquina. Si el backend de pruebas está en otro lado, pon su nombre en `network.allow`:

```json title="lynkeus.config.json"
{
  "apiUrl": "https://api.staging.example.com",
  "network": { "allow": ["api.staging.example.com", "*.cdn.example.com"] }
}
```

`allow` es una lista de textos, vacía por defecto. Cada uno es el nombre de un servidor, sin `https://`, puerto ni ruta; con `*.` delante vale para todos los que cuelgan de ese nombre, pero no para el nombre solo. Las peticiones, las imágenes y los WebSockets hacia cualquier otro servidor siguen fallando como si no hubiera red.

Los casos crean usuarios y modifican datos, así que nunca pongas ahí producción. Si tu FastSim es anterior a esta lista, la corrida no empieza y te dice cómo actualizarlo. En un dispositivo y en el host sin pantalla la clave no tiene efecto.

## Respuestas de la guía (`setup`)

Aquí queda lo que la persona eligió en cada paso de [`lynkeus setup guide`](/es/reference/cli/#lynkeus-setup-guide). Como el archivo se sube al repositorio, otra persona del equipo, u otro agente, sigue desde ese punto. Lo escribe `--choose`:

```json title="lynkeus.config.json"
{ "setup": { "backend": "local", "sign-in": "session" } }
```

## Reportes (`report`)

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `report.project` | texto | el nombre de la carpeta de la app | El proyecto bajo el que se archivan las ejecuciones en el servicio de reportes. `--project` lo cambia para un comando. |
| `report.push.caseRun` | booleano | `false` | Sube cada `case run` sin `--push`. Sin `--out`, su carpeta queda en `.lynkeus/runs/push/`. `--no-push` saltea una ejecución. |
| `report.push.evidence` | booleano | `false` | Sube cada ejecución de `evidence`. |
| `report.push.ci` | booleano | `false` | Sube lo que ejecuta `lynkeus ci`. Si está `ci.push`, gana ese. |
| `report.afterPush` | `"keep"` o `"delete"` | `"keep"` | Qué pasa con la carpeta de una ejecución (`case run --out`) cuando se sube. Con `"delete"`, se borra en cuanto el servicio tiene todos sus archivos; si alguno no se subió, la carpeta se conserva y lo dice. Con `"keep"` queda en disco, y [`lynkeus report prune`](/es/reference/cli/#lynkeus-report-prune) libera las viejas. |

## Backend (`backend`)

Cómo se levanta en esta máquina el backend con el que habla la app. Lynkeus no conoce tu backend: solo ejecuta los comandos que declares aquí, desde la carpeta del proyecto.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `backend.up` | texto | ninguno | El comando de shell que levanta el backend y vuelve. Si termina con un código distinto de 0, la ejecución se detiene. |
| `backend.down` | texto | ninguno | El comando que lo baja. `lynkeus ci` lo ejecuta al terminar. `case run` nunca lo ejecuta: cuando levantó el backend, te dice con qué comando bajarlo. |
| `backend.ready` | texto | ninguno | Una URL que responde con éxito cuando el backend ya puede servir. |
| `backend.timeoutMs` | número (ms) | `300000` | Cuánto espera a esa URL. |

Si están `up` y `ready`, `case run` y `fastsim start` consultan primero `ready`. Si no responde, ejecutan `up`, esperan a `ready` y dejan el backend levantado. Con `--no-backend` no hacen nada de esto. [`lynkeus setup guide`](/es/reference/cli/#lynkeus-setup-guide) da por listo un backend local solo cuando estas dos claves están, para que quien abra el proyecto después no tenga que saber cómo se levanta.

## CI (`ci`)

Lo lee [`lynkeus ci`](/es/reference/cli/#lynkeus-ci), que levanta el backend y los hosts, ejecuta la suite y lo desmonta. Lynkeus no conoce tu backend: solo ejecuta los comandos que declares aquí, desde la carpeta de la app.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `ci.backend.up` | texto | ninguno | El comando de shell que levanta el backend. Si termina con un código distinto de 0, `lynkeus ci` se detiene. Sin `ci.backend`, `lynkeus ci` usa [`backend`](#backend-backend); si tampoco está, no se levanta nada. |
| `ci.backend.down` | texto | ninguno | El comando que lo baja al terminar, salvo con `--keep-up`. |
| `ci.backend.ready` | texto | ninguno | Una URL que responde con éxito cuando el backend ya puede servir. `lynkeus ci` la consulta hasta que responde. |
| `ci.backend.timeoutMs` | número (ms) | `300000` | Cuánto espera a esa URL. |
| `ci.hosts.count` | número | `2` | Cuántos hosts y jobs. `--jobs` lo reemplaza. |
| `ci.hosts.command` | texto | un host sin pantalla | El comando que arranca un host. Con `cases.targets`, se usa para el destino de FastSim de la plataforma de su bundle, o para `headless` si no arranca FastSim. `{port}` es el puerto donde se conecta; el primero sale de `LYNKEUS_PORT` o de `port` (`8123` si no hay ninguno) y los demás lo siguen. Por defecto, `headless start` con ese puerto. |
| `ci.hosts.timeoutMs` | número (ms) | `600000` | Cuánto puede tardar cada host en conectarse; compilar la app es lo lento. Se pasa a `case run` como `--host-timeout`. |
| `ci.push` | booleano | `report.push.ci` | Sube la ejecución al servicio de reportes. Necesita una clave: `LYNKEUS_REPORTS_KEY` o `.lynkeus/reports.env`. Si la subida falla, el resumen del job lo dice y el código de salida sigue siendo el de la suite. |
| `ci.run` | lista de textos | ninguno | Opciones extra de `case run`, tal como las escribirías en la línea de comandos. |

## Arranque

Con qué arranca `lynkeus case run` los hosts cuando las opciones no lo dicen. Ver [Datos de arranque](/es/reference/cli/#datos-de-arranque).

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `launch.seed` | texto o número | ninguno | Vuelve repetibles los valores al azar. Igual que `--seed`. |
| `launch.locale` | texto | ninguno | Una etiqueta de idioma, por ejemplo `es-ES`. Igual que `--locale`. |
| `launch.timeZone` | texto | ninguno | Una zona horaria IANA, por ejemplo `Europe/Madrid`. Igual que `--time-zone`. |
| `launch.epoch` | texto | ninguno | El instante en que empieza el reloj de la app, en ISO 8601. Igual que `--epoch`. Vale para todos los casos de la corrida, y el backend sigue con su propia hora. Si un caso necesita otra hora del día (un servicio que cierra de noche), puede fijar su propio reloj en su encabezado con [`launch: { time: "12:00" }`](/es/reference/case-format/#el-reloj-de-un-caso), sin tocar el de los demás casos. |

## Idioma

Lynkeus nunca lee los textos de tu app para adivinar su idioma. Estas dos claves se lo dicen, y él solo las pasa adelante.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `language` | texto | ninguno | El idioma que habla la app, por ejemplo `"es"`. |
| `locale` | objeto | ninguno | `{ "languageTag": "es-MX", "country": "MX" }`. Los dos campos son opcionales. |

Se usan en tres lugares: `lynkeus os language` toma este idioma cuando no le das uno, la entrada que genera `headless init` simula esta configuración regional, y `lynkeus mcp` se la informa al cliente para que un modelo que lee las pantallas sepa en qué idioma están.

## Lint

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `lintBaseline` | texto | ninguno | El archivo de referencia contra el que compara `lynkeus lint` cuando no le das `--baseline`. Un hallazgo se reconoce por su regla, su `testID` y aquello de lo que trata, no por su mensaje; un archivo guardado antes de la versión 0.3.0 sigue comparando por el mensaje hasta que lo guardas otra vez con `lynkeus lint --save`. |
| `lint.i18nKeyPatterns` | lista de textos | dos patrones (ver abajo) | Expresiones regulares que describen cómo se ve una clave de traducción sin traducir. No distinguen mayúsculas. Una lista vacía apaga la regla. |
| `lint.minTouchTarget` | número (puntos) | `44` | El lado más chico que se acepta para un objetivo táctil. |
| `lint.contrast` | `false` u objeto | activado | Cómo se mide el contraste del texto. `false` apaga la comprobación. |
| `lint.contrast.normal` | número | `4.5` | La relación de contraste mínima para texto común. |
| `lint.contrast.large` | número | `3` | La relación mínima para texto grande: 18 puntos, o 14 en negrita. |
| `lint.contrast.ignore` | lista de textos | ninguno | Expresiones regulares de `testID` que la comprobación de contraste deja fuera. |

:::note[Desde 0.3.0]
`lint.contrast` existe desde la versión 0.3.0.
:::

Por defecto, `i18nKeyPatterns` reconoce dos formas: tres o más segmentos separados por puntos (`home.header.title`) y tres o más segmentos separados por guiones bajos (`home_header_title`). Si las claves de tu app tienen otra forma, o si tu app muestra textos legítimos con esa forma, cámbialo aquí.

Los valores por defecto del contraste son los de WCAG 2. La guía [Lint y contraste](/es/guides/lint-and-contrast/) explica cada regla.

## Recorridos automáticos

Estas claves las leen `lynkeus crawl` y `lynkeus smoke`.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `errorCopy` | lista de textos | ninguno | Expresiones regulares para el texto que tu app muestra cuando algo se rompió. `smoke` y `crawl` informan cada coincidencia como un problema. |
| `crawl.never` | lista de textos | ninguno | Controles que el recorrido nunca pulsa. |
| `crawl.close` | lista de textos | ninguno | Controles que cierran una capa que la app abre por encima de la pantalla. |
| `crawl.back` | lista de textos | ninguno | Controles que vuelven atrás. Si no declaras ninguno, el recorrido toma como tal un control pequeño en la esquina superior izquierda. |
| `crawl.login` | texto o lista de pasos | ninguno | Cómo iniciar sesión: el nombre de una macro de `cases.macros` (`"app.signIn"`) o una lista de pasos. El recorrido la ejecuta cuando un toque cerró la sesión y el camino de vuelta queda detrás del inicio de sesión, y también al empezar, si arranca en la pantalla que esos pasos esperan (el primer `app.wait` o `app.see` de una ruta). Si lo primero que esperan es un control (`#login-button`), el recorrido inicia sesión solo mientras ese control está en pantalla: con la sesión ya iniciada no la ejecuta nunca, y una ruta a la que no llega se informa como cualquier otro problema. Esos pasos pueden llamar a los fixtures del proyecto (por ejemplo, `create_user` dentro de la macro), igual que en un caso: `crawl` y `smoke` arrancan `cases.fixtures` la primera vez que inician sesión. |
| `crawl.toggles` | sí o no | `false` | Si el recorrido pulsa también interruptores, casillas y demás toggles, deshaciendo cada cambio enseguida. Apagado, no los toca, porque lo que cambian puede quedar guardado en el dispositivo, y los enumera en el resumen. |

Las expresiones de `crawl.never`, `crawl.close` y `crawl.back` se comparan contra el `testID` y contra la etiqueta de cada control. Tanto estas como las de `errorCopy` no distinguen mayúsculas de minúsculas.

:::caution
`crawl.never` empieza vacío a propósito. Lynkeus no trae ninguna lista de palabras peligrosas, porque cuáles controles son irreversibles depende de cada app. Antes de recorrer una app conectada a datos que te importan, declara aquí lo que no se debe tocar: borrar la cuenta, pagar, enviar.
:::

## Casos (`cases`)

Todo lo que necesita `lynkeus case run` está bajo la clave `cases`. `lynkeus case init` escribe una versión inicial.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `cases.dir` | texto | `cases` | La carpeta donde viven los casos. Sin archivos en la línea de comandos, `case run` ejecuta todos los `.md` que haya allí y en sus subcarpetas, en orden de ruta; también acepta una carpeta como argumento. |
| `cases.start` | texto | ninguno | La pantalla donde empieza un caso, para los borradores de `lynkeus case new`: la primera que ve una persona que ya inició sesión, por ejemplo. |
| `cases.targets` | lista de textos | ninguno | Dónde tiene que pasar un caso en este proyecto: cualquiera de `headless`, `fastsim:ios`, `fastsim:android`, `ios` (la app en el simulador de iOS) y `android` (la app en el emulador de Android o en un teléfono). `case run --on targets` corre cada caso ahí y en ningún otro lado; si a la máquina le falta un destino declarado, la comprobación queda incompleta. `lynkeus ci` corre los de `headless` y FastSim. El `targets` del encabezado de un caso reemplaza esta lista para ese caso. Si falta, `lynkeus init` escribe una propuesta y `lynkeus status` la muestra. |
| `cases.stepCeilingMs` | número | `180000` | Cuánto puede durar un paso sin `timeoutMs` antes de fallar por trabado (la app o su host dejaron de contestar). Un paso que declara `timeoutMs` tiene ese tiempo más 30 segundos. Dentro de una macro, cada paso tiene su propio límite. |
| `cases.flows` | texto | `flows` | La carpeta donde viven los flows que un caso ejecuta con `app.run`. |
| `cases.fixtures` | objeto | ninguno | El comando que responde los pasos de fixtures. Ver abajo. |
| `cases.inspect` | texto | `inspect` | El nombre del fixture por el que `assert` lee el backend. |
| `cases.refs` | objeto | ninguno | Qué parámetros apuntan a algo que creó un paso anterior. Ver abajo. |
| `cases.macros` | objeto | ninguno | Pasos propios del proyecto: un nombre y la lista de pasos que representa. |
| `cases.coverage` | objeto | ninguno | Qué pantallas entran en la cifra de `lynkeus case coverage` (`include` y `exclude`). Ver abajo. |
| `cases.interruptions` | lista | ninguno | Lo que la app puede poner en medio de cualquier paso, y cómo quitarlo. |
| `cases.ignoreErrorHosts` | lista de textos | ninguno | Servidores, con sus subdominios, cuyas peticiones fallidas nunca entran en la lista de errores nuevos de un caso que pasó: un servicio de geolocalización por IP, el endpoint de un SDK de analítica. Los fallos contra cualquier otro servidor que no sea el backend de la app (local, o el de `apiUrl`) recién se consideran nuevos cuando aparecen en dos pasadas seguidas. |
| `cases.nativeHttp` | objeto | ninguno | La forma de la respuesta de un cliente HTTP nativo, para que `app.mock` responda sus llamadas. |
| `cases.nativeMocks` | objeto | ninguno | Qué responden los SDK nativos que un host sin pantalla no puede ejecutar, y el valor de las constantes nativas que el host no conoce. |
| `cases.nativeViews` | objeto | ninguno | Vistas nativas que Lynkeus FastSim no tiene, dibujadas como un componente que sí conoce (`"TextInput"`). |
| `cases.stillIgnore` | lista de textos | ninguno | Elementos que se mueven solos (`#testId` o texto) y que no cuentan al comprobar que la pantalla quedó quieta en un host. |
| `cases.knownNoise` | lista de textos | ninguno | Palabras o `/regex/` de motivos que `why` y los fallos no deben repetir, y de valores nativos que nadie necesita responder. |
| `cases.serverEvents` | objeto | ninguno | Un fixture que dice qué le contó el backend a su propia analítica en cada paso, para los reportes. |
| `cases.appEvents` | objeto | ninguno | El servicio al que va la lista de eventos propia de la app, para que el reporte lo nombre en vez de "App". |

Las rutas de `dir`, `flows` y `fixtures.cwd` son relativas al archivo de configuración que las declara.

### `cases.fixtures`

Los **fixtures** son los datos de prueba que un caso prepara en el backend. Lynkeus no sabe nada de tu backend: arranca un comando tuyo una vez por ejecución y le habla en líneas de JSON, una de ida y una de vuelta por paso. El protocolo está en la guía de [Fixtures](/es/guides/fixtures/).

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `command` | texto | obligatorio | El comando que se ejecuta, tal como lo escribirías en un shell. Puede ser cualquier cosa que lea una línea y escriba otra: un script de Node, un runner de Rails, un contenedor. |
| `cwd` | texto | `.` | La carpeta desde la que se ejecuta. |
| `env` | objeto de textos | ninguno | Variables de entorno adicionales para el comando. Se suman a las del proceso de Lynkeus. |
| `timeoutMs` | número (ms) | `120000` | Cuánto esperar la respuesta de cada paso. |

### `cases.coverage`

La cifra de `lynkeus case coverage` se calcula sobre las pantallas a las que una persona puede llegar de verdad. Las que nada abre quedan fuera, en una lista aparte y con la prueba de por qué:

- **dead** (muerta): ninguna llamada de navegación, enlace profundo, pestaña ni menú lateral la abre, y ninguna corrida pasó nunca por ella.
- **dev-only** (solo desarrollo): el navegador la registra únicamente en una compilación de desarrollo (dentro de `__DEV__` o de una comprobación del entorno como `ENV !== 'production'`), o solo la abre código que corre en desarrollo.
- **dev-menu**: solo se llega desde una opción del menú de desarrollo de React Native (`DevSettings.addMenuItem`).

En la salida JSON están bajo `unreachable`. Ninguna pantalla desaparece sin decirlo, y la última palabra es tuya:

```json
{
  "cases": {
    "coverage": {
      "include": ["Promo.Landing"],
      "exclude": { "Legacy.Checkout": "solo existe para versiones de la app anteriores a la 4.0" }
    }
  }
}
```

`include` vuelve a contar rutas en las que Lynkeus no encontró cómo entrar. Pasa, por ejemplo, con una pantalla que la app abre con un nombre que arma en tiempo de ejecución, como el que trae una notificación push o una respuesta del servidor; si la app navega así, la salida de la cobertura dice en qué archivos. `exclude` saca rutas de la cifra, cada una con su motivo, y las muestra junto a ese motivo. Una entrada sin motivo se sigue contando, y la salida lo avisa.

### `cases.stillIgnore`

En un host de FastSim, después de cada paso la corrida espera a que la pantalla deje de moverse antes de guardar el cuadro. Hay pantallas que no paran nunca: un saldo que se actualiza solo, un indicador que late, una animación en bucle. Ahí cada paso sale marcado como cuadro de una pantalla en movimiento aunque el caso esté bien.

Esos elementos van en `stillIgnore`, y la comprobación los deja afuera:

```json
"cases": { "stillIgnore": ["#balance-ticker", "En vivo"] }
```

Si la entrada empieza con `#` es un `testId`; si no, es el texto que muestra el elemento. Cuando el host avisa que la pantalla sigue moviéndose, la corrida saca dos capturas con un instante de diferencia y las compara en todo menos en esos elementos. Si nada más cambió, el cuadro cuenta como quieto. Si los elementos de la lista tapan más de un cuarto de la pantalla, no se dejan afuera: una comparación que se salta casi toda la imagen no demuestra nada. Los dispositivos y el host headless no usan esta opción.

Cuando el cuadro de un paso sigue en movimiento, el aviso que aparece después del caso dice dónde. La corrida compara dos capturas sacadas con un instante de diferencia y, por cada zona que cambió, nombra el elemento que está ahí y su recuadro en puntos, por ejemplo `#balance ("$12.30") (x 16, y 120, 200×40 pt)`, junto con la entrada que habría que agregar acá. Un elemento sin `testID` cuyo texto cambia mientras se mueve no se puede reconocer por el texto: hay que ponerle un `testID`. Si ya configuraste `stillIgnore`, el aviso dice además qué entradas encontraron un elemento en esa pantalla y que la pantalla se movió fuera de ellas, o que ninguna encontró nada. Así se nota enseguida cuando una entrada puesta a ojo no sirvió. Un elemento que aparece en movimiento en cinco cuadros o más de la corrida se avisa una sola vez, con la cantidad de cuadros y de casos y la entrada que falta; el detalle cuadro por cuadro queda en `--verbose` y, si usaste `evidence`, en `answer.txt`.

### `cases.knownNoise`

En todo proyecto hay motivos que salen en cada fallo y nunca son la causa: el SDK de chat de soporte que llama a sus propios servidores (un host de FastSim no tiene red hacia afuera), la nota de que la app usa un cliente HTTP nativo, una constante nativa que la app lee y que ningún caso necesita. Si los anotas una vez, dejan de encabezar cada respuesta:

```json
"cases": {
  "knownNoise": [
    "this host has no network: GET /api/v1/apps/",
    "react-native-blob-util",
    "/SCREEN_CORNER_RADIUS$/"
  ]
}
```

Cada entrada son palabras que el motivo contiene, sin importar mayúsculas, o una expresión regular entre barras. Los motivos de `why`, o de un fallo en la respuesta de `case run`, que coinciden se omiten y se cuentan en una sola línea (`· 2 reason(s) cases.knownNoise names left out`); con `verbose` aparecen todos. Un valor nativo que la corrida leyó sin respuesta (`Modulo.CONSTANTE`) y coincide tampoco se lista al final. Los reportes guardan todos los motivos.

Aunque no configures nada, un motivo que una respuesta anterior del mismo proceso (una sesión de MCP o del CLI) ya mostró completo vuelve resumido en una línea al final. Cuenta solo lo que llegó a mostrarse: cuando corres con `--on` o con `evidence`, la respuesta resume cada caso en una línea, y lo que quedó adentro no cuenta como dicho. Además, `why --case` siempre muestra primero la causa del paso que falló y la pantalla en el momento del fallo, así que nunca contesta solo con esa línea: `· said earlier in this session, left out: …`. Con `verbose` pasa lo mismo: se pide para ver la pantalla entera y todas las peticiones, corrida tras corrida, y el mismo motivo repetido debajo de cada fallo tapaba el que sí lo explicaba. Igual se tratan la lista de valores nativos de la corrida, la línea de que un host sin red no tuvo respuesta de otro host (`1 request(s) off this machine got no answer, …`) y la nota de la corrida sobre esos hosts: se muestran completas una vez por sesión y después en una línea o nada. Y si el backend propio de la app, en esta máquina, respondió, la petición a otro host que el host sin red no pudo enviar pasa al final de la lista.

### `cases.appEvents`

La lista de eventos propia de la app (su comando `events`) no dice a qué servicio fue cada evento, y el reporte los
muestra como "App". Cuando la app le pasa todos sus eventos a un servicio, nombralo: `{ "provider": "mixpanel" }`.

### `cases.serverEvents`

Lo que el backend mandó a su analítica mientras corría un paso, que el reporte muestra debajo del paso junto a lo que mandó la app.
Después de cada paso de la app, en una corrida que guarda evidencia, Lynkeus llama al fixture con `{ "since": "<inicio del paso, ISO>" }`.
El fixture responde `{ "events": [{ "name": "…", "props": { … }, "provider": "…" }] }`; `event` y `payload` se leen
como `name` y `props`.

```json
"serverEvents": { "fixture": "backend_events", "provider": "mixpanel" }
```

| Clave | Tipo | Qué es |
| --- | --- | --- |
| `fixture` | texto | El comando de fixtures al que se pregunta. |
| `provider` | texto | El servicio, cuando los eventos del fixture no lo nombran. Por defecto `backend`. |

Lynkeus espera la respuesta 20 segundos como máximo. Si no llega, el caso sigue con un aviso y deja de preguntar: los pasos
que quedan van al reporte sin los eventos del backend.

### `cases.refs`

`refs` evita repetir identificadores en cada paso. Cada entrada dice: "el parámetro con este nombre apunta a tal campo de lo que respondió un paso anterior".

Con `"refs": { "user": "user_id" }`:

```yaml
setup:
  - create_user: { as: u, name: "Ana" }   # responde { "user_id": "u_1", … }
steps:
  - give_points: { user: u, points: 25 }  # el fixture recibe user_id: "u_1"
  - give_points: { points: 5 }            # sin `user`: recibe el último user_id creado
```

Un paso que nombra `user: u` llega al fixture como `user_id`, leído de lo que guardó `as: u`. Un paso que no nombra ningún usuario recibe el más reciente, sea cual sea el fixture; el pedido lo marca en `implied` para que el servidor de fixtures sepa que el paso no lo nombró. Con `user: false`, el paso no manda ningún usuario.

### `cases.macros`

Un macro le pone nombre a una secuencia de pasos, para que los casos digan `app.login` en lugar de repetir cuatro líneas. La clave es el nombre del paso y el valor es la lista de pasos que representa. Dentro, `{{param.x}}` es lo que el caso le pasó.

La sintaxis completa, con `when`, `unless` y `on`, está en [Formato de un caso](/es/reference/case-format/#macros).

### `cases.interruptions`

Cada entrada describe algo que la app puede mostrar en cualquier momento, como una pantalla de bloqueo o un aviso de consentimiento, y los pasos que lo quitan.

| Clave | Tipo | Qué hace |
|---|---|---|
| `see` | texto (un objetivo) | Lo que delata la interrupción, por ejemplo `"#unlock-keypad"`. |
| `do` | lista de pasos | Los pasos que la resuelven. |
| `unless` | texto (expresión regular) | Opcional. Si el paso en curso coincide con esta expresión, es un paso que trata justamente de esa pantalla y se deja en paz. No distingue mayúsculas. Se compara con los destinos, textos y testID del paso; las rutas que nombra no cuentan (`Profile.ChangePin` en una espera no coincide con `pin`). |

### `cases.nativeHttp`

Una app que manda sus requests con un cliente HTTP nativo (un paquete como `react-native-ssl-pinning`, o su propio cliente de red) recibe las respuestas armadas por ese cliente, no como una respuesta de `fetch`. Lynkeus ve esos requests en un build de desarrollo, y `app.mock` los puede responder cuando conoce esa forma. Cada clave es el módulo nativo del cliente, y su valor dice en qué campo va cada parte de la respuesta. Un módulo que figura acá se observa se llame como se llame: un cliente cuyo nombre no dice HTTP (`AppTransport`) se ve en cuanto lo agregas.

```json
"nativeHttp": {
  "HttpClient": { "status": "code", "ok": "ok", "headers": "headers", "body": "data" },
  "AppTransport": { "status": "statusCode", "body": "body" }
}
```

| Clave | Qué indica |
|---|---|
| `status` | El campo con el status HTTP. Obligatoria. |
| `body` | El campo con el cuerpo; si es JSON, va ya parseado. Obligatoria. |
| `ok` | Un campo que vale `true` si el status es menor que 400. |
| `headers` | El campo con los headers del mock. |

Si un mock coincide con una llamada de un cliente que no tiene su forma acá, la llamada de la app falla, el paso que se estaba ejecutando también, y el error explica qué configurar.

### `cases.nativeMocks`

Un host sin pantalla no puede ejecutar SDK nativos de terceros: una pasarela de pago, un verificador de identidad. `nativeMocks` dice qué responde cada llamada.

Cada clave tiene la forma `Módulo.método`, con el nombre del módulo nativo tal como aparece en `NativeModules`. El valor tiene dos campos, ambos opcionales:

| Campo | Qué hace |
|---|---|
| `result` | El valor con el que se resuelve la llamada. |
| `sync` | Opcional, junto con `result`. La llamada devuelve `result` directamente en lugar de una Promise. Si no lo pones, Lynkeus lo deduce del spec TurboModule del módulo: un método que no devuelve una Promise (`getWindowDimensions: () => WindowDimensions`) responde en el momento, y `getConstants` responde así siempre. En Lynkeus FastSim y en el host sin pantalla, las entradas con `result` le llegan al host cuando arranca, así que también se responde una llamada que la app hace mientras carga. |
| `screen` | Muestra una página sustituta, con `title`, y opcionalmente `subtitle`, `image` (una URI) y `buttons`. |
| `callback` | Para un método que responde llamando a una función de la app y no con una promesa: la lista exacta de argumentos que recibe esa función, por ejemplo `[true]`. Si solo pones `result`, recibe `(null, result)`, o `(result)` cuando justo antes se pasó otra función para los errores. No se combina con `sync` ni con `screen`. |
| `restart` | Con `true`, en Lynkeus FastSim la llamada vuelve a arrancar el JavaScript de la app dentro del mismo host y conserva lo que guardó. Puede ir con `result`, si la llamada además tiene que devolver algo. |

`buttons` es un objeto que va de la etiqueta de cada botón al resultado que devuelve. Cada botón se puede pulsar como `#native-mock-<etiqueta>`.

```json
"nativeMocks": {
  "IdentitySdk.start": {
    "screen": {
      "title": "Verificación de identidad",
      "buttons": { "approve": { "status": "approved" }, "reject": { "status": "rejected" } }
    }
  }
}
```

La configuración se envía a la app al comienzo de cada caso, así que un caso nunca hereda lo que cambió el anterior. Un paso puede cambiarla en medio del caso; `null` quita el mock de una clave:

```yaml
- app.call:
    command: nativeMocks
    params: { set: { "IdentitySdk.start": { result: { status: "rejected" } } } }
```

#### Apps que se reinician solas

Hay apps que se reinician después de cambiar el idioma, el tema o la cuenta, y lo hacen con un módulo nativo propio, por ejemplo `AppRestart.restart()`. Ese módulo no existe en FastSim: la llamada no hace nada y el caso se queda esperando una pantalla que no llega. La solución es declarar que ese método reinicia:

```json
"nativeMocks": {
  "AppRestart.restart": { "restart": true }
}
```

Con eso, la app arranca de nuevo desde su entrada, con el almacenamiento, MMKV y el llavero intactos, y el caso sigue desde la pantalla que abra. No hace falta declarar nada para `DevSettings.reload()` de React Native, `RNRestart.restart()` de `react-native-restart` ni `reloadAsync()` de `expo-updates`: FastSim ya los reinicia por su cuenta.

Si la app llama a un método con nombre de reinicio (`restart`, `reload`, `relaunch`, `restartApp`) y no tiene entrada, una corrida en FastSim lo muestra bajo `restarts Lynkeus FastSim did not do`, junto con la entrada que falta.

La corrida no arranca, y el error nombra la entrada, si `restart` no es `true` ni `false`, si la clave no tiene la forma `Módulo.método`, o si la entrada mezcla `restart` con campos de constante (`value`, `ios`, `android`, `absent`) o con `screen`. Junto a `restart` solo caben `result` y `sync`. El host sin pantalla no reinicia la app.

#### Constantes nativas

Una clave también puede nombrar una constante en lugar de un método: `Módulo.nombre`, que la app lee como `NativeModules.Módulo.nombre`. Ni Lynkeus FastSim ni el host sin pantalla conocen todos los valores que un teléfono real entrega a sus apps. Una propiedad que nadie responde puede leerse como `true` en Lynkeus FastSim y como `undefined` en el host sin pantalla, y cualquiera de las dos lecturas puede llevar a la app por el camino equivocado: un diseño de tableta, una animación omitida. En los kits posteriores al 2026.12.06, FastSim lee una constante en mayúsculas (`BUNDLE_VERSION`) como `undefined`. Si la app la manda al backend, por ejemplo como versión en un encabezado, al servidor le llega el texto `"undefined"`, y la corrida dice qué encabezado y en qué petición.

Al terminar una corrida, los dos hosts informan qué propiedades leyó la app sin que ellos pudieran responderlas. El resumen las nombra en una sola línea, una vez aunque varios destinos lean lo mismo; con `--verbose` enumera cada una con lo que leyó la app y un fragmento de `nativeMocks` listo para pegar, y `run.json` guarda la lista en `nativeValues`. Si la app la llamó, era un método y no aparece. Si la leyó y nunca la llamó, hay dos posibilidades: es una constante que quedó en `true`, o es un método del que la app solo guardó la referencia (`setFocusTo: Native.setFocusTo`), y eso no es un problema. Para distinguirlas, Lynkeus lee la especificación TurboModule del módulo en el mismo lugar donde la busca codegen, la carpeta que indica `codegenConfig.jsSrcsDir` en el `package.json` de la librería. Lo que la especificación declara como método no se informa; lo que declara como constante se informa como tal. Si no hay especificación, la propiedad aparece como dudosa y el fragmento aclara que sirve solo para una constante: un método al que se le fija un valor deja de poder llamarse.

Además, FastSim responde algunas constantes de expo-application con un valor de ejemplo en lugar de dejarlas vacías: `applicationId` (`com.example.app`), `applicationName` (`App`), `nativeApplicationVersion` (`1.0.0`) y `nativeBuildVersion` (`1`). Después de una corrida en FastSim de una app que usa `expo-application`, el resumen las enumera junto a lo que dice la configuración de la app (el nombre, la versión y el build de `app.json`, el bundle id y el paquete), con un fragmento de `nativeMocks` para fijarlas.

| Campo | Tipo | Qué hace |
|---|---|---|
| `value` | cualquiera | Lo que se lee en ambas plataformas. `false` y `null` también son valores. |
| `ios`, `android` | cualquiera | El valor en una sola plataforma; allí tiene prioridad sobre `value`. |
| `absent` | `true` o una lista de plataformas | La propiedad no existe en esa plataforma, así que se lee `undefined`. |

```json
"nativeMocks": {
  "RNDeviceInfo.isTablet": { "value": false },
  "RNHaptics.supportedLevels": { "ios": 3, "android": 1 },
  "RNScreenRecord.isCaptured": { "absent": ["android"] }
}
```

La app lee una constante la primera vez que toca el módulo, de modo que el host las aplica al arrancar: la CLI se las pasa en su entorno (`LYNKEUS_NATIVE_VALUES`, en JSON) y, en el host sin pantalla, las lee `installDefaultMocks` de la app. Un `set` a mitad de un caso solo afecta a lo que la app aún no leyó.

El valor correcto está en el código nativo de la librería. Busca en `node_modules/<librería>` el fuente de iOS (`constantsToExport`, `getConstants`) o de Android (`getConstants()` del módulo en Java o Kotlin) que la define, o pídeselo a un agente: la respuesta de `case_run` por MCP trae la misma lista.

Igual que en un dispositivo, una constante también aparece en `getConstants()` del módulo. Con `"RNDeviceInfo.isTablet": { "value": false }`, tanto `NativeModules.RNDeviceInfo.isTablet` como `NativeModules.RNDeviceInfo.getConstants().isTablet` valen `false`. El host sin pantalla lo hace con cualquier módulo, y si el módulo ya tiene su propio `getConstants()`, tus valores van por encima de lo que devuelve; FastSim lo hace con los módulos para los que no tiene un reemplazo propio. Si prefieres dar el objeto entero, usa la llamada como clave: `"RNDeviceInfo.getConstants": { "value": { "isTablet": false } }` (también sirve con `result`). Lynkeus además toma cada clave del objeto como una constante suelta, de modo que `NativeModules.RNDeviceInfo.isTablet` también la devuelve, con cualquier versión del kit de FastSim. Si escribiste una entrada propia para esa constante (`"RNDeviceInfo.isTablet"`), esa manda sobre la clave del objeto. Cuando el `value` o el `result` de una entrada `getConstants` no es un objeto, la corrida no arranca y el error muestra las dos formas válidas.

Solo se detectan las propiedades leídas directamente del módulo. Lo que la app obtiene con `getConstants()` viene de un objeto simple: una clave que falta ahí da `undefined` y no se lista.

#### La vuelta del inicio de sesión en un navegador dentro de la app

Lynkeus FastSim no dibuja navegadores dentro de la app. Una `ASWebAuthenticationSession` (el inicio de sesión de `openAuthSessionAsync` en expo-web-browser, de react-native-app-auth o de la sesión de autenticación de react-native-inappbrowser) no tiene una página donde iniciar sesión, así que la sesión necesita la URL con la que el proveedor habría devuelto a la app. Se la das como una constante con la clase nativa como clave; así le llega a cualquier librería que abra la sesión:

```json
"nativeMocks": {
  "ASWebAuthenticationSession.callbackURL": { "value": "myapp://auth?code=test-code" }
}
```

Con `{ "ios": "…" }` vale solo en iOS. El caso comprueba que el navegador se abrió donde correspondía con [`app.see: { browser: … }`](/es/reference/case-format/#appsee) y sigue como sigue la app cuando el proveedor responde. En un dispositivo la sesión es real: inicia sesión una persona o una cuenta de prueba.


### `cases.nativeViews`

Lynkeus FastSim no tiene todas las vistas nativas que puede traer una app. Una que no tiene se dibuja como una caja vacía y lo que se escribe nunca le llega. Si esa vista es un componente que FastSim sí conoce con algo agregado, por ejemplo un `TextInput` que además acepta pegar imágenes, `nativeViews` le dice a FastSim que la dibuje y la trate como ese componente:

```json
"cases": {
  "nativeViews": { "MyNativeInput": "TextInput" }
}
```

La clave es el nombre con el que el código nativo de la app registra la vista; el valor, el componente con el que FastSim la dibuja. El único valor admitido es `"TextInput"`: con cualquier otro, `case run` no arranca y dice cuáles acepta. Cuando la app monta una vista que FastSim no tiene y que lleva las props de un `TextInput`, el host lo dice y la respuesta de `case run` repite esa línea, con el `nativeViews` que la resuelve. En un dispositivo la vista es la real y esta configuración no se usa.

## Lo que no va en este archivo

- **El token.** Es un secreto. `lynkeus init` lo crea en `.lynkeus/token`, fuera de git, y el CLI, el servidor MCP y el plugin `lynkeus-agent/babel` lo leen de ahí; `LYNKEUS_TOKEN` en el entorno gana sobre ese archivo. No lo pongas en `lynkeus.config.json`, que se sube al repositorio.
- **La dirección y la clave del servicio de reportes.** La dirección va en `LYNKEUS_REPORTS_URL`; la clave, en `LYNKEUS_REPORTS_KEY` o en `.lynkeus/reports.env`, que crea `lynkeus reports setup` y git ignora.

Las dos están en [Variables de entorno](/es/reference/environment-variables/).
