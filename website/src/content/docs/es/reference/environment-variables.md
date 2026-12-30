---
title: Variables de entorno
description: Todas las variables de entorno que leen el CLI, el agente y el host sin pantalla, quién las lee y qué hacen.
---

Lynkeus lee del entorno lo que no conviene escribir en un archivo: los secretos, y lo que cambia de una máquina a otra o de una ejecución a otra. Esta página lista cada variable, quién la lee y qué efecto tiene.

Hay tres lectores posibles. El **CLI** es el proceso `lynkeus` que ejecutas en la terminal o en CI. El **host sin pantalla** (headless) es la app corriendo en Node, que arranca `lynkeus headless start`. La **app** es tu build de depuración en un simulador, un emulador o un dispositivo.

## Resumen

| Variable | Quién la lee | Para qué |
|---|---|---|
| [`LYNKEUS_TOKEN`](#lynkeus_token) | CLI, host sin pantalla, app | El secreto compartido entre la app y su driver. Si no está, se usa `.lynkeus/token`. |
| [`LYNKEUS_PORT`](#lynkeus_port) | CLI, host sin pantalla | El puerto donde se encuentran el driver y la app. |
| [`LYNKEUS_HOST`](#lynkeus_host) | host sin pantalla | Dónde escucha el driver, cuando no está en la misma máquina. |
| [`LYNKEUS_DEVICE`](#lynkeus_device) | CLI | Qué simulador usar. |
| [`LYNKEUS_APP_ID`](#lynkeus_app_id) | CLI | El identificador de la app. |
| [`LYNKEUS_ATTACH_TIMEOUT_MS`](#lynkeus_attach_timeout_ms) | CLI | Cuánto esperar a que la app se conecte. |
| [`LYNKEUS_CONFIG`](#lynkeus_config) | CLI | Un segundo archivo de configuración. |
| [`LYNKEUS_SEED`](#lynkeus_seed) | CLI | Vuelve repetibles los valores al azar de los casos. |
| [`LYNKEUS_LOCALE`](#lynkeus_locale-lynkeus_time_zone-y-lynkeus_epoch) | CLI, host sin pantalla | La etiqueta de idioma con la que arranca el host. |
| [`LYNKEUS_TIME_ZONE`](#lynkeus_locale-lynkeus_time_zone-y-lynkeus_epoch) | CLI, host sin pantalla | La zona horaria con la que arranca el host. |
| [`LYNKEUS_EPOCH`](#lynkeus_locale-lynkeus_time_zone-y-lynkeus_epoch) | CLI, host sin pantalla | El instante en que empieza el reloj de la app. |
| [`LYNKEUS_RECORD_SCREENS`](#lynkeus_record_screens) | CLI | Graba la estructura de cada pantalla que se lee. |
| [`LYNKEUS_LAUNCH_ARGS_DIR`](#lynkeus_launch_args_dir) | CLI | Carpeta donde queda guardado el idioma que fijó `os language` en un simulador. |
| [`LYNKEUS_LOCK_DIR` y `LYNKEUS_PICK_PORTS_FROM`](#lynkeus_lock_dir-y-lynkeus_pick_ports_from) | CLI | Separan un grupo de corridas del resto de las corridas de la máquina. |
| [`LYNKEUS_REPORTS_URL`](#lynkeus_reports_url-y-lynkeus_reports_key) | CLI | La dirección del servicio de reportes. |
| [`LYNKEUS_REPORTS_KEY`](#lynkeus_reports_url-y-lynkeus_reports_key) | CLI | La clave de API de la organización. |

Cuando un valor se puede dar por varios caminos, la opción de la línea de comandos gana sobre la variable de entorno, y la variable de entorno gana sobre `lynkeus.config.json`.

## Conexión entre la app y el driver

### `LYNKEUS_TOKEN`

El secreto que comparten la app y su driver. Cuando la app se monta con un token, solo atiende al driver que lo presenta; así, ningún otro proceso de la máquina puede manejarla.

No hace falta definir la variable a mano. `lynkeus init` crea un token para el proyecto en `.lynkeus/token` (fuera de git), y el CLI, el servidor MCP, `headless start` y el plugin de Babel lo leen de ahí. Cuando `LYNKEUS_TOKEN` está definida, gana sobre el archivo. Las páginas de instalación muestran el camino sin variables; lo que sigue describe cómo se usa la variable cuando quieres un valor distinto del archivo.

La leen estas partes, y todas tienen que ver el mismo valor:

| Quién | Cómo la usa |
|---|---|
| El CLI | La presenta a la app en su primer mensaje, en cada comando que se conecta. |
| `lynkeus headless start` | La exige, de la variable o del archivo: sin token se niega a arrancar. Se la pasa a la app alojada como su token. |
| Tu app | La lee donde montas el agente: `auto({ token: process.env.LYNKEUS_TOKEN })`. |
| Metro, en una app de React Native | El plugin `lynkeus-agent/babel` lee la variable del entorno de Metro y escribe su valor en el bundle de desarrollo, donde la app lo encuentra. |

```bash
export LYNKEUS_TOKEN=un-secreto-por-maquina
npx lynkeus screen
```

En la app, la situación es distinta de la del CLI. React Native no le da a la app ningún entorno: dentro de un bundle, `process.env.LYNKEUS_TOKEN` vale `undefined` mientras nada escriba ahí el valor. De eso se encarga `lynkeus-agent/babel`, un plugin de Babel que viene con el agente y que `lynkeus init` agrega a `babel.config.js`:

```js title="babel.config.js"
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: ['lynkeus-agent/babel'],
};
```

Con el plugin puesto, lo que cuenta es el entorno de Metro:

```bash
# La terminal de Metro: el valor que la app va a recibir
LYNKEUS_TOKEN=un-secreto-por-maquina npx react-native start --reset-cache
```

- **Si usas la variable, arranca Metro con `LYNKEUS_TOKEN` definida**, con el mismo valor que lee el CLI. Sin ella, el plugin toma el de `.lynkeus/token`.
- **Después de cambiar el valor, arranca Metro una vez con `--reset-cache`.** Metro guarda lo que ya transformó, y sin eso la app sigue con el valor anterior.
- **El plugin solo escribe en un bundle de desarrollo.** En un bundle de producción el token nunca se escribe.

Si la app pasa un token y le llega vacío, el agente queda apagado, y la app lo dice en su log con una línea que empieza con `lynkeus: the app passed a token and it is empty`. No pasa a atender sin token. Lo mismo vale para una app que llama a `auto()` sin `token`; solo `allowUnauthenticated: true` hace que atienda sin él.

:::note[Desde 0.3.0]
El plugin `lynkeus-agent/babel` y la regla del token vacío llegan con la versión 0.3.0. Antes, un token vacío se trataba como "sin token".
:::

:::note[En Expo]
Expo solo incorpora al bundle las variables que empiezan con `EXPO_PUBLIC_`. La app lee el token de `EXPO_PUBLIC_LYNKEUS_TOKEN`, y el CLI sigue leyendo `LYNKEUS_TOKEN`. Las dos tienen que tener el mismo valor. Una app de Expo no necesita el plugin de Babel. Los pasos están en la [instalación en Expo](/es/getting-started/installation-expo/).
:::

Si los valores no coinciden, la app rechaza al driver y el CLI termina con `No app attached on …`. Ese síntoma está en [Solución de problemas](/es/troubleshooting/).

### `LYNKEUS_PORT`

El puerto donde escucha el driver y al que se conecta la app. Por defecto es `8123`. Reemplaza a `port` de `lynkeus.config.json`.

La leen el CLI, para saber dónde escuchar, y `lynkeus headless start`, que escribe ese puerto en el host que arranca. Con la misma variable en los dos, el par queda apuntando al mismo puerto.

Sirve para tener varios pares funcionando en una misma máquina, por ejemplo al ejecutar casos en paralelo:

```bash
# Terminal 1: un host y su driver en 8124
LYNKEUS_PORT=8124 LYNKEUS_TOKEN=secreto npx lynkeus headless start

# Terminal 2
LYNKEUS_PORT=8124 LYNKEUS_TOKEN=secreto npx lynkeus screen
```

:::caution
Una app en un simulador o en un dispositivo no lee esta variable. Se conecta al puerto que recibió en la opción `port` de `auto()` o de `<Lynkeus>`, que por defecto es `8123`. Si mueves el driver con `LYNKEUS_PORT`, pásale el mismo puerto a la app al montarla.
:::

Si el puerto ya está en uso, el CLI falla con `Port 8123 is already taken: another Lynkeus run is probably still driving the app there. Stop it, or use another port (LYNKEUS_PORT, --ports).`

### `LYNKEUS_HOST`

Dónde escucha el driver. La lee solo el host sin pantalla, y hace falta cuando el host y su driver no están en el mismo lugar: un contenedor que tiene que conectarse hacia afuera, por ejemplo.

```bash
LYNKEUS_HOST=<dirección-del-driver> LYNKEUS_TOKEN=secreto npx lynkeus headless start
```

Sin ella, el host busca al driver en la misma máquina.

## Qué dispositivo y qué app

### `LYNKEUS_DEVICE`

El UDID o el nombre del simulador que usa el CLI. Reemplaza a `device` de la configuración, y la opción `--device` la reemplaza a ella. Acepta un nombre parcial.

Sin ningún valor, el CLI usa el primer simulador encendido. Si nombras uno que no está encendido, falla con `No booted simulator matching "<nombre>".`

### `LYNKEUS_APP_ID`

El bundle id o application id de la app. Reemplaza a `app` de la configuración, y la opción `--app` la reemplaza a ella. Lo usan `lynkeus launch`, la opción `--launch` y los comandos que actúan sobre el simulador.

### `LYNKEUS_ATTACH_TIMEOUT_MS`

Cuánto espera el CLI a que la app se conecte, en milisegundos. Por defecto `15000`. Reemplaza a `attachTimeout` de la configuración, y la opción `--attach-timeout` la reemplaza a ella.

Conviene subirla en CI, donde una app puede tardar más en arrancar:

```bash
LYNKEUS_ATTACH_TIMEOUT_MS=60000 npx lynkeus case run
```

## Casos

### `LYNKEUS_CONFIG`

La ruta de un segundo archivo de configuración, que se lee encima del `lynkeus.config.json` de la app. Existe porque los casos y los fixtures suelen vivir en un repositorio propio.

```bash
LYNKEUS_CONFIG=../qa-suite/lynkeus.config.json npx lynkeus case run
```

Las claves de primer nivel del segundo archivo reemplazan enteras a las del primero, y las rutas bajo su clave `cases` son relativas a ese archivo. Los detalles están en [Configuración](/es/reference/configuration/#un-segundo-archivo-con-lynkeus_config).

### `LYNKEUS_SEED`

:::note[Desde 0.3.0]
`LYNKEUS_SEED` existe desde la versión 0.3.0.
:::

Hace que las referencias `{{random.letters}}` y `{{random.digits}}` de un caso den los mismos valores en cada ejecución.

Sin la variable, esos valores son nuevos cada vez. Con ella definida con cualquier valor, cada caso obtiene siempre los mismos, y distintos de los del caso de al lado. Es lo que hace falta para comparar las pantallas de dos ejecuciones: si el nombre del usuario cambia cada vez, todas las capturas difieren.

```bash
LYNKEUS_SEED=1 npx lynkeus case run --out run --screenshots
```

La opción `--seed` y la clave `launch.seed` de `lynkeus.config.json` tienen prioridad sobre la variable. Los hosts que arranca la ejecución también la reciben, y el host sin pantalla hace que `Math.random` se repita. El host que `--host-command` arranca para cada caso recibe la semilla junto con el id del caso (`<semilla>:<id del caso>`): así cada caso saca sus propios valores, como una app recién instalada en un teléfono, y un id que la app guarda para su instalación no se repite de un caso a otro: ver [Datos de arranque](/es/reference/cli/#datos-de-arranque).

### `LYNKEUS_LOCALE`, `LYNKEUS_TIME_ZONE` y `LYNKEUS_EPOCH`

El CLI las lee como última fuente de `--locale`, `--time-zone` y `--epoch`, y las lee también el host que arranca la ejecución. Cuando `case run --host` o `--host-command` levantan el host, el CLI las pone en su entorno (y `TZ` con la zona horaria), así que casi nunca hace falta definirlas a mano. El host sin pantalla responde con ellas a `react-native-localize` y arranca `Date` en el epoch. [Lynkeus FastSim](/es/guides/fastsim/) las usa como valores por defecto de `--locale`, `--timezone` y `--epoch`.

```bash
LYNKEUS_TIME_ZONE=Europe/Madrid LYNKEUS_EPOCH=2026-03-01T09:00:00Z npx lynkeus case run --host
```

Los valores dependen de la semilla y del id del caso. Cambiar el valor de la semilla cambia todos los valores.

### `LYNKEUS_RECORD_SCREENS`

Con el valor `1`, cada `lynkeus screen` guarda la estructura de la pantalla en `.lynkeus/screens/` y avisa de lo que cambió desde la última lectura. Es lo mismo que pasar `--record` en cada llamada.

```bash
LYNKEUS_RECORD_SCREENS=1 npx lynkeus screen
```

Solo el valor exacto `1` la activa. Lo grabado es lo que después lee `lynkeus map changes`.

### `LYNKEUS_LAUNCH_ARGS_DIR`

La lee el CLI y solo importa en el simulador de iOS, que olvida los argumentos de arranque de una app en cuanto se cierra. Para que el idioma elegido con [`os language`](/es/reference/cli/#lynkeus-os-language) no se pierda, Lynkeus lo anota en un archivo por simulador y lo vuelve a pasar cada vez que abre la app. Por defecto esos archivos están en `~/.cache/lynkeus/launch-args` (o en `$XDG_CACHE_HOME/lynkeus/launch-args`); con esta variable eliges otra carpeta. En Android no hace falta: el sistema recuerda el idioma de cada app.

### `LYNKEUS_LOCK_DIR` y `LYNKEUS_PICK_PORTS_FROM`

Las lee el CLI. Cada `case run` reserva sus puertos de driver con un archivo por puerto en la carpeta temporal de la máquina, para que dos corridas no manejen la misma app; si una corrida encuentra el puerto reservado, no arranca. Cuando la corrida elige puertos libres por su cuenta (`--jobs`, `--host` o `--host-command` sin `--ports`), los busca a partir del siguiente al puerto por defecto.

`LYNKEUS_LOCK_DIR` lleva esos archivos a otra carpeta y `LYNKEUS_PICK_PORTS_FROM` fija el puerto más bajo que se puede elegir. Conviene definir las dos en procesos que nunca deben cruzarse con las corridas reales de la máquina: los tests unitarios de Lynkeus lo hacen, y también sirve para un entorno aislado o para un segundo job de CI en un runner compartido con puertos propios. Las corridas con valores distintos no ven las reservas de las otras, así que dales rangos de puertos que no se pisen.

```bash
LYNKEUS_LOCK_DIR=$(mktemp -d) LYNKEUS_PICK_PORTS_FROM=40000 npx lynkeus case run --jobs 4 --host
```

## Reportes

### `LYNKEUS_REPORTS_URL` y `LYNKEUS_REPORTS_KEY`

La dirección del servicio de reportes y la clave de API de la organización. Las leen las ejecuciones que se suben (`case run`, `evidence` y `ci`), `status`, `lynkeus reports` y los comandos `lynkeus report` que hablan con el servicio. Sin la variable, la CLI lee la clave de `.lynkeus/reports.env`, que crea `lynkeus reports setup` y git ignora. La dirección es `https://lynkeus.io` si no defines otra.

```bash
export LYNKEUS_REPORTS_KEY=lk_…
npx lynkeus case run --out run --screenshots --push
```

La dirección tiene que ser HTTPS; solo se admite otra cosa si apunta a loopback (`localhost`, `127.0.0.1`, `::1`), para un servicio en tu propia máquina. Tampoco puede llevar usuario y clave incrustados. La subida no sigue redirecciones, de modo que un servicio que se mudó no puede desviar tu clave a otro sitio: si un push falla con `the reports service must use HTTPS outside loopback`, pon en `LYNKEUS_REPORTS_URL` la dirección que responde directamente. Si dentro de la carpeta de la ejecución hay un enlace simbólico, o un enlace duro a un archivo de afuera, se rechaza (`file path escapes the run directory`) y no se envía lo que señala.

Sin clave, los comandos `report` terminan con `set LYNKEUS_REPORTS_KEY to an API key of your organization (lynkeus.io, API keys), or run `lynkeus reports setup` for a key file; …`. Una ejecución que se iba a subir corre igual y avisa que no se subió.

La clave se crea en el servicio, en la sección de claves de API, y se muestra una sola vez. Es un secreto: en CI va en los secretos del repositorio, nunca en el archivo del workflow.

```yaml
- run: npx lynkeus case run --out run --screenshots --video --push
  env:
    LYNKEUS_REPORTS_URL: https://lynkeus.io
    LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}
```

La guía de [Reportes](/es/guides/reports/) cubre el recorrido completo.

`lynkeus relay` lee estas mismas dos variables y, para la clave, también `LYNKEUS_CLOUD_KEY` si la primera no existe. Mira [`lynkeus relay`](/es/reference/cli/#lynkeus-relay).

## Variables de otros que Lynkeus lee o define

Estas variables no son de Lynkeus, pero influyen en lo que hace.

| Variable | Quién la lee | Qué pasa |
|---|---|---|
| `GITHUB_HEAD_REF`, `GITHUB_REF_NAME` | CLI | `case run --out` anota en `run.json` la rama desde la que se hizo la ejecución. En GitHub Actions la toma de estas variables, en ese orden; fuera de ahí, se la pregunta a git. |
| `NODE_OPTIONS` | `headless start` | Le agrega `--dns-result-order=ipv4first` antes de arrancar jest, y conserva lo que ya tuviera. Node resuelve `localhost` primero como IPv6, y un backend local suele escuchar solo en IPv4. |
| `CI` | `headless start`, `case run` | `headless start` la define como `1` para el proceso de jest que aloja la app. `case run` no dibuja su línea de estado en la terminal cuando `CI` está definida. |
| `LYNKEUS_HEADLESS` | `headless start` la define | Vale `1` en el proceso de jest que aloja la app. La configuración de jest de tu app puede leerla para saber que arranca un host y no sus tests unitarios: un `setup` que reemplaza por completo un SDK nativo puede dejarlo real ahí, para que la llamada llegue al sustituto de Lynkeus. |
| la de la que tu app lee la dirección de su API (se detecta; `apiEnv` la fija) | host sin pantalla | `headless start` la define con `apiUrl` cuando el entorno no la trae. No hay un nombre por defecto. El host no revisa su valor: la barrera de red mantiene a la app lejos de los hosts que no son locales. |
| `EXPO_PUBLIC_LYNKEUS_TOKEN` | tu app en Expo | El token, con el prefijo que Expo exige para incorporarlo al bundle. Si llega vacío, el agente queda apagado. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | tu backend | No la lee Lynkeus. Es la variable estándar de OpenTelemetry con la que tu backend sabe adónde exportar sus trazas. Con `case run --traces`, apúntala a `http://localhost:4318`, o al puerto de `--traces-port`. Ver [Trazas del backend](/es/guides/backend-traces/). |

## Variables en los casos y en los fixtures

Además de las anteriores, hay dos lugares donde el entorno entra en una ejecución por decisión tuya:

- **`{{env.NOMBRE}}` en un caso.** Cualquier paso puede leer una variable de entorno del proceso del CLI. Si la variable no está definida, el paso falla con `{{env.NOMBRE}} is empty`.
- **`cases.fixtures.env` en la configuración.** Variables adicionales para el comando de fixtures. Se suman al entorno del CLI, que el comando hereda completo.

```yaml
steps:
  - app.type: { text: "{{env.QA_PASSWORD}}", target: "#password-input" }
```
