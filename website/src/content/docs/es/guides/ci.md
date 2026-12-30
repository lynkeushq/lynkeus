---
title: Ejecutar en CI
description: Qué necesita un job de integración continua para correr los casos de Lynkeus, qué host conviene usar, cómo paralelizar y cómo dejar el reporte en el pull request.
---

Un test que solo corre en la máquina de quien lo escribió protege poco. El objetivo de esta guía es que tus casos corran en cada pull request y que, cuando uno falle, quien lo vea tenga un enlace con todo lo necesario para entenderlo.

Lynkeus no publica una acción propia para ejecutar casos: un job de CI ejecuta los mismos comandos que usas en tu terminal. Aquí verás qué necesita ese job, cómo elegir dónde corre la app y un flujo de trabajo de ejemplo para GitHub Actions que puedes adaptar a cualquier otro sistema.

## Antes de empezar

- Tus casos pasan en tu máquina ([escribir casos](/es/guides/writing-cases/)).
- Sabes cómo levantar tu backend en un entorno de pruebas, con datos de prueba.
- Si vas a subir reportes, tienes una clave del servicio ([reportes](/es/guides/reports/)).

## Deja que `ci setup` escriba el flujo

```bash
npx lynkeus ci setup
```

Mira el repositorio y responde un plan sin escribir nada: qué CI encontró, el gestor de paquetes, qué correría cada pull request y en qué destinos, en qué runner, cuánto tardaría (según la última ejecución local de cada caso que pasó en ese destino de CI, sin contar las que guardaron capturas o video, y dice de qué fechas son; un caso que nunca pasó ahí, o que solo pasó en un dispositivo, queda fuera de la estimación y se cuenta aparte; los casos cuyo `targets:` no incluye ningún destino de CI, como los que son solo para dispositivos, no suman y aparecen aparte), si la app necesita un backend y qué secretos lee el job, cada uno con el comando que lo carga. Con `gh` autenticado, marca los que ya están. No pide, lee ni imprime ningún valor.

Si los casos de un destino ya corrieron en esta máquina y pasó menos de la mitad, el plan empieza con un aviso (`⚠ only 1 of 18 cases have passed on headless on this machine`): tal como están, el job haría fallar al resto, así que conviene hacerlos pasar ahí antes. Si `cases.targets` solo nombra destinos que un job de CI no puede levantar (`ios`, `android`), el plan dice que cada pull request no correría nada, y `--write` no escribe ningún flujo.

Cuando el plan te cierre, `npx lynkeus ci setup --write` escribe `.github/workflows/lynkeus.yml` en la raíz del repositorio (si la app está en una carpeta, el job corre ahí). En cada pull request, el job ejecuta `lynkeus ci --affected`, guarda la ejecución como artefacto y deja un comentario que los siguientes pushes actualizan. El comentario dice primero qué se rompió y qué cambio lo causó (si cambió un texto o un testID, con su clave y su archivo); después, qué esperaba el caso frente a lo que había en pantalla, sus pasos marcados con ✓ y ✗, si el texto nuevo era intencional y qué hacer en cada caso, y el comando para reproducirlo. Varias fallas se agrupan por causa, se listan los eventos o errores que cambiaron en casos que pasaron, y una línea dice cuántos casos corrieron y cómo bajar la ejecución. Un destino que dibuja agrega la pantalla del momento del fallo cuando las ejecuciones se suben (`report.push.ci`) y, si hay película, un GIF de los segundos previos (los destinos de FastSim se filman cuando la ejecución se sube; las películas y los GIF se guardan si el plan de tu organización conserva películas). El host sin pantalla no dibuja, así que el comentario muestra la pantalla leída como texto. Con `ci setup --base-frames`, el flujo además ejecuta todos los casos en cada push a la rama por defecto y guarda sus capturas, y la falla se muestra junto a cómo se veía el mismo paso ahí (un job más por merge). El job instala con tu gestor de paquetes (un proyecto pnpm sin `packageManager` usa el pnpm que lo instaló, porque la última versión mayor que trae corepack puede rechazar su lockfile) y ejecuta tu dependencia `lynkeus` si la tienes; si no, `npx lynkeus@<tu versión>`. Nunca pisa un flujo existente, y si otro ya ejecuta Lynkeus lo avisa en lugar de correr los casos dos veces (`--force` salta ambas cosas).

Antes comprueba que el job podría instalar. Si `package.json` pide una versión de `lynkeus`, `lynkeus-agent` o `lynkeus-headless` que el registro de CI no tiene (por ejemplo, un build publicado solo en tu máquina), o si el `.npmrc` del proyecto apunta a un registro en localhost, el plan avisa que el flujo fallaría y `--write` no lo escribe hasta que esa versión se publique o dependas de una que ya exista. Si lo que falta es una versión preliminar de Lynkeus (`0.7.7-dev.…`), es lo esperable y el plan lo dice así, sin pedirte que la publiques: `--write --force` escribe el flujo igual, y el job instala en cuanto ese build esté en el registro. El registro que consulta es el del `.npmrc` del proyecto o, si no hay ninguno, el npm público, sin importar tu configuración local de npm.

A GitLab CI, CircleCI, Bitrise y EAS Workflows los detecta y te dice qué ejecutar, sin escribir sus archivos. Por MCP la herramienta es `ci_setup`, y el agente escribe solo después de que aceptas. `npx lynkeus status` dice si CI ejecuta los casos y, con `gh`, cómo terminó la última vez.

## Qué necesita un job

| Necesidad | Detalle |
|---|---|
| Node 22 o posterior | Para la CLI y para el host sin pantalla. |
| Las dependencias de la app | Incluidos `lynkeus` y `lynkeus-agent`, instalados como dependencias de desarrollo. |
| Un host | Dónde corre la app durante el test. Se elige en la sección siguiente. |
| `LYNKEUS_TOKEN` | El secreto compartido entre la app y quien la maneja. Debe tener el mismo valor en ambos lados. |
| El backend | El que el job está probando: su imagen, con su base de datos y su caché como servicios, y datos de prueba. No hace falta un entorno compartido. |
| El comando de fixtures | Lo que declaraste en `cases.fixtures`, con acceso a ese backend. |
| Las variables del servicio de reportes | `LYNKEUS_REPORTS_KEY`, solo si usas `--push` (y `LYNKEUS_REPORTS_URL` para un servicio distinto de lynkeus.io). |

## Elige el host

El host es dónde corre la app durante el test. Hay dos opciones, y la mayoría de los equipos termina usando ambas.

| | Host sin pantalla (headless) | Simulador o emulador |
|---|---|---|
| Qué es | La app alojada en Node, bajo jest. | La app instalada en un simulador de iOS o un emulador de Android. |
| Qué necesita el runner | Solo Node. | Las herramientas de la plataforma, un build de depuración y el dispositivo virtual encendido. |
| Arranque | Unos 40 segundos, sin compilar nada. | El tiempo de compilar e instalar el build. |
| Capa nativa | Simulada: cámara, biometría e integraciones con el sistema son dobles de prueba. | Real. |
| Capturas de pantalla | No: no dibuja nada que capturar. | Sí. |
| Paralelismo | Un host por puerto, tantos como núcleos tengas. | Un dispositivo virtual por trabajo. |

La recomendación: corre toda la suite en el host sin pantalla en cada pull request, porque es rápido y no depende de animaciones. Reserva el simulador para lo que el host sin pantalla no puede decirte: gestos nativos complejos, lo que muestra un WebView, la entrega de notificaciones, los fallos nativos y los píxeles. Los casos son los mismos; solo cambia cómo arranca el host. Los detalles están en [la plataforma headless](/es/platforms/headless/).

## 1. Prepara la entrada del host sin pantalla

Esto se hace una vez, en tu máquina, y se sube al repositorio:

```bash
npx lynkeus headless init
npx lynkeus headless doctor
```

`headless init` escribe la entrada del host en la raíz de la app (`lynkeus.headless.tsx`), fuera de la carpeta de casos: los dobles de prueba predeterminados y la entrada propia de tu app. La barrera de red del host la mantiene lejos de los hosts que no son locales. `headless doctor` lista qué módulos nativos simula Lynkeus y cuáles todavía necesitan un doble tuyo; `--fix` escribe esos dobles.

Comprueba que arranca antes de llevarlo a CI:

```bash
LYNKEUS_TOKEN=secret npx lynkeus case run --host
```

## 2. Escribe el flujo de trabajo

Este ejemplo corre todos los casos en el host sin pantalla y sube el reporte:

```yaml title=".github/workflows/lynkeus.yml"
name: lynkeus
on:
  pull_request:

jobs:
  cases:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 22

      # Instala las dependencias con el gestor que use tu proyecto
      - run: yarn install --frozen-lockfile

      # Aquí va lo que levanta tu backend de pruebas y carga sus datos

      - name: Ejecutar los casos
        run: npx lynkeus case run --host --out run --push
        env:
          LYNKEUS_TOKEN: ${{ secrets.LYNKEUS_TOKEN }}
          LYNKEUS_REPORTS_URL: https://lynkeus.io
          LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}
```

Lo que hace la línea central:

- `--host` arranca `headless start` para la ejecución y lo detiene al terminar. No hay que manejar el proceso a mano.
- `--out run` guarda la ejecución como directorio.
- `--push` la sube al terminar e imprime la dirección del reporte.

Deberías ver, al final del registro del paso, el resumen y el enlace:

```text
✅ settings-dark-mode
❌ checkout-gift
1/2 passed
report: https://lynkeus.io/r/…
newly failing (1): checkout-gift
```

El paso termina con código 1 si algún caso falló, y eso marca el job como fallido. Un caso que el host no puede ejecutar (`unsupported`) no hace fallar la ejecución. Tampoco lo hace uno marcado con [`knownBug`](/es/reference/case-format/#errores-conocidos) mientras siga fallando. Si la subida del reporte falla, el resultado de los casos no cambia.

El reporte lleva la rama y el commit de la ejecución. En GitHub Actions, la rama se toma del pull request.

## 3. Deja el resultado en el pull request

Para que nadie tenga que abrir el registro del job, publica las líneas importantes como comentario:

```yaml
      - name: Ejecutar los casos
        # pipefail: sin él, el paso tomaría el código de salida de tee y nunca fallaría
        run: |
          set -o pipefail
          npx lynkeus case run --host --out run --push | tee lynkeus.log
        env:
          LYNKEUS_TOKEN: ${{ secrets.LYNKEUS_TOKEN }}
          LYNKEUS_REPORTS_URL: https://lynkeus.io
          LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}

      - name: Comentar en el pull request
        if: always() && github.event_name == 'pull_request'
        run: gh pr comment ${{ github.event.pull_request.number }} --body "$(grep -E '^(report:|newly failing|fixed since)' lynkeus.log)"
        env:
          GH_TOKEN: ${{ github.token }}
```

El comentario contiene el enlace al reporte y qué casos se rompieron o se arreglaron respecto de la ejecución anterior. El job necesita permiso de escritura sobre los pull requests.

## 4. Corre varios casos a la vez

Cada trabajo en paralelo necesita su propio host, y cada host marca a su propio puerto. `LYNKEUS_PORT` mueve al host y a quien lo maneja juntos:

```yaml
      - name: Ejecutar los casos en paralelo
        run: |
          LYNKEUS_PORT=8123 npx lynkeus headless start &
          LYNKEUS_PORT=8124 npx lynkeus headless start &
          npx lynkeus case run --jobs 2 --ports 8123,8124 --attach-timeout 120000 --out run --push
        env:
          LYNKEUS_TOKEN: ${{ secrets.LYNKEUS_TOKEN }}
          LYNKEUS_REPORTS_URL: https://lynkeus.io
          LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}
```

`--attach-timeout` le da a la app más tiempo para conectarse: el valor predeterminado es de 15 segundos y un host recién lanzado tarda más en estar listo. Los casos más largos se toman primero, para que los trabajos terminen juntos.

Con trabajos en paralelo, asegúrate de que cada caso cree sus propios datos. Dos casos que comparten un usuario se pisan.

Los casos que corren a la vez comparten el backend. Un caso que cambia lo que ven todos (un flag global, un ajuste para todos los usuarios) rompería a los que corren a su lado, así que márcalo con `exclusive: true` en su encabezado: `case run --jobs` lo ejecuta solo, esperando a que terminen los que están en curso y sin dejar empezar a ningún otro hasta que termina. Su `setup` nunca se prepara por adelantado.

El backend también decide cuántos hosts conviene arrancar. Un servidor de desarrollo que recarga el código suele aguantar unas dos apps a la vez; con más, las peticiones tardan segundos o responden 503 y la corrida se alarga en vez de acortarse. Elige `hosts.count` según el backend que levanta el job, después de medir la suite con `--jobs 1` y `--jobs 2`. El tiempo que estima `ci setup` divide lo que tardaron los casos entre los hosts, y aclara que supone un backend que da abasto. Mientras corre una suite, `case status` avisa si los casos están tardando más que antes y ajusta el tiempo restante.

## `lynkeus ci`: todo en un comando

El flujo de las secciones anteriores (levantar el backend, arrancar N hosts, repartir los casos, subir el reporte y bajarlo todo) se puede declarar una vez en `lynkeus.config.json` y ejecutar con un solo comando:

```json title="lynkeus.config.json"
{
  "ci": {
    "backend": {
      "up": "docker compose up -d",
      "down": "docker compose down",
      "ready": "http://127.0.0.1:3000/health"
    },
    "hosts": { "count": 4 },
    "push": true
  }
}
```

```yaml
      - run: npx lynkeus ci
        env:
          LYNKEUS_TOKEN: ${{ secrets.LYNKEUS_TOKEN }}
          LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}
```

`lynkeus ci` ejecuta `backend.up`, espera a que `backend.ready` responda, ejecuta `case run --jobs <n> --ports … --host-command … --keep-hosts --out lynkeus-run` (más `--screenshots` si `hosts.command` arranca hosts que dibujan, como Lynkeus FastSim, `--push` si `ci.push` es verdadero y lo que pongas en `ci.run`; el host headless por defecto no dibuja nada, así que no se le piden capturas) y, pase lo que pase, ejecuta `backend.down`. Los hosts (por defecto, un `headless start` por puerto; `hosts.command` lo cambia) los arranca `case run`, uno por trabajo, y los reinicia si mueren o se quedan sin memoria, de modo que un host caído se lleva un caso y no todos los siguientes. Los puertos empiezan en `LYNKEUS_PORT` o en `port` de la configuración (`8123` si no hay ninguno). Si en uno ya escucha otro proceso (un `lynkeus mcp` que dejaste abierto en el proyecto, por ejemplo) o lo tiene reservado otra ejecución de casos, `lynkeus ci` lo salta y avisa qué puertos tomaron sus hosts. Al terminar, al fallar o al recibir Ctrl-C o SIGTERM detiene todos los hosts que arrancó, incluso si `case run` murió antes de hacerlo. Cuando la ejecución termina bien, `case run` espera a que sus hosts se cierren; el aviso `▸ stopped N host(s) the run left running` solo aparece si `case run` murió o lo mataron. Su código de salida es el de la suite. Lynkeus no conoce tu backend: solo ejecuta los comandos que declares.

Dos opciones útiles:

- `--affected` ejecuta solo los casos que alcanzan los cambios de la rama contra `--base` (por defecto `origin/main`), los mismos que da `lynkeus case impact`. Las pantallas a las que un caso llega tocando botones se conocen por su última ejecución aprobada, que queda en `.lynkeus/seen` (fuera de git). Un caso sin ese registro corre siempre que el cambio alcance alguna pantalla, y el job dice cuántos corrieron por eso: un checkout recién hecho nunca ejecuta menos casos que tu máquina. Los flujos que genera Lynkeus conservan la carpeta entre jobs con `actions/cache`; la primera ejecución de un pull request todavía no tiene registros y corre todos, y en los siguientes pushes solo lo que alcanza el cambio. Construye el mapa si todavía no existe. Si ningún caso queda alcanzado, no ejecuta nada y lo dice. Si hay casos pero ningún destino donde CI pueda correrlos (por ejemplo, porque `cases.targets` solo nombra dispositivos), el job falla y el comentario explica que no se probó nada y por qué: un pull request nunca queda en verde sin haberse probado. El checkout tiene que traer el historial para que `--base` exista (`fetch-depth: 0`). Si git no puede hacer el diff (la base no está en el checkout, o el checkout es superficial y no llega al punto donde la rama se separó), el job falla y explica cómo arreglarlo; nunca pasa en verde sin haber ejecutado nada. Con `--on-diff-error all`, en ese caso ejecuta todos los casos. Antes de confiar en `--affected` o en `case impact`, haz commit de la configuración de Lynkeus (el montaje del agente, `lynkeus.headless.tsx`, `lynkeus.config.json`). Todos los casos corren con ella: mientras no esté en un commit, o falte en la base, el diff alcanza a todos los casos y la respuesta nombra el archivo (`lynkeus.headless.tsx changed, which the cases run with`). Cuando la base ya la tiene, solo aparece lo que el cambio alcanza.
- `--dry-run` imprime lo que haría (qué casos, qué backend, cuántos hosts) sin ejecutar nada. `--keep-up` deja el backend levantado al terminar, para investigar un fallo; los hosts terminan con la ejecución.

Cuando existe `$GITHUB_STEP_SUMMARY`, `lynkeus ci` escribe ahí el resumen del job: cuántos casos pasaron, una tabla con los que fallaron y el enlace al reporte.

### Con los destinos que declaró el proyecto

Si `lynkeus.config.json` dice en `cases.targets` dónde tienen que pasar los casos, `lynkeus ci` se guía por eso: corre cada caso en los destinos declarados que un job puede levantar por su cuenta, es decir `headless`, `fastsim:ios` y `fastsim:android`. Con `"targets": ["fastsim:ios", "fastsim:android"]`, el job corre todos los casos en FastSim para iOS, después en FastSim para Android, y nunca en headless.

Los destinos van uno detrás del otro, cada uno con sus `ci.hosts.count` hosts, para que el runner no cargue con los hosts de dos destinos al mismo tiempo. Si hay más de uno, cada ejecución queda en su carpeta (`lynkeus-run/fastsim-ios`, `lynkeus-run/headless`) y el resumen nombra cada caso con su destino y enlaza el reporte de cada uno. Un destino de FastSim usa `ci.hosts.command` si ese comando arranca FastSim con un bundle de la misma plataforma; si no, el FastSim instalado para esa plataforma con su último bundle dentro de `.lynkeus`. Un `ci.hosts.command` que no arranca FastSim se toma como tu propio host headless.

`ios` y `android` necesitan un simulador, un emulador o un teléfono: el job los menciona como no corridos, y se comprueban con `case run --on targets` en una máquina que tenga uno. Si un destino de FastSim declarado no puede arrancar en el job (no está instalado o no hay bundle de esa plataforma), el job falla y avisa que la comprobación quedó incompleta, en lugar de pasar con menos destinos de los declarados. Sin `cases.targets`, todo sigue como antes: cada caso en `ci.hosts.command` o en hosts headless. `--dry-run` muestra el plan de cada destino.

El token no sale de `.lynkeus/token`, porque ese archivo no está en un checkout limpio: en CI, `LYNKEUS_TOKEN` tiene que estar definida.

## Seguir la ejecución

En un job de CI la salida no es una terminal (y `CI` está definida), así que `case run` no dibuja su línea de estado. Dos alternativas:

- `--progress json` imprime un evento por línea en la salida estándar (el resumen pasa a la salida de error), que un script puede leer.
- `progress.ndjson` queda en la carpeta de `--out` y `lynkeus case status <carpeta>` lo resume desde cualquier terminal que tenga acceso a ella: cuántos casos van, qué corre cada trabajo, en qué sección y cuánto falta, calculado con lo que tardó cada caso la última vez que pasó.

Con `--push`, el reporte se crea al empezar la ejecución y se llena caso por caso, así que su dirección sirve desde el primer caso: puedes dejarla en el pull request mientras la suite sigue corriendo.

## Saber qué pantallas toca un pull request

Hay una pieza que sí viene lista. Este comando escribe un flujo de trabajo en tu repositorio:

```bash
npx lynkeus map ci
```

```text
wrote .github/workflows/lynkeus-map-check.yml (lynkeus@^0.7.7, --depth 4)
```

En cada pull request, ese flujo construye el mapa de la app a partir del código (sin app ni dispositivo), ejecuta `map check` contra la rama base y mantiene actualizado un único comentario con las pantallas que el cambio alcanza. Sirve para decidir qué casos importan en esa rama. `--depth <n>` fija a cuántas importaciones de distancia mira. Por defecto son 4, igual que en `case impact` y `ci --affected`: así el comentario y los casos que corre el pipeline coinciden. `--force` sobrescribe el archivo si ya existe.

Con `--cases`, el mismo flujo suma un segundo job que corre `lynkeus ci --affected` en cada pull request: los casos que alcanza el cambio se ejecutan en los destinos de CI del proyecto, es decir las entradas `headless` y de FastSim de `cases.targets`. El job corre en `macos-latest` si incluye `fastsim:ios`; si no, en `ubuntu-latest`. Como los bundles no se suben al repositorio, para cada plataforma de FastSim el job instala FastSim (tu organización tiene que tenerlo habilitado) y arma el bundle antes de correr. La versión de lynkeus que usa el flujo es la que pide la app; si el registro de CI (el del `.npmrc` del proyecto o el npm público) todavía no tiene publicada ninguna versión en ese rango (por ejemplo, porque la app usa un build de desarrollo de una versión que aún no salió), el flujo usa la última publicada y `map ci` avisa que hay que actualizarla cuando salga la nueva. Ese job necesita un backend al que la app llegue (`ci.backend`) y estos secretos en el repositorio: `LYNKEUS_TOKEN` siempre, `LYNKEUS_CLOUD_KEY` si usa Lynkeus FastSim y `LYNKEUS_REPORTS_KEY` si `ci.push` está activo. No viene activado porque sin eso el job falla. Si el proyecto declara destinos que un job puede correr y no pasas `--cases`, `map ci` termina con una línea que cuenta qué agregaría y qué secretos pide.

La versión de lynkeus que usa el flujo sale de tu `package.json`: el rango que declares para `lynkeus` o, si no está, para `lynkeus-agent` o `lynkeus-headless`, que se publican juntos. Si no hay ninguno, usa la versión del CLI que lo escribió. Si la app fija una versión preliminar (`lynkeus-agent` en `0.7.7-dev.…`), el flujo corre ese mismo build, `lynkeus@0.7.7-dev.…`, para que el CLI y el agente que maneja nunca sean versiones distintas. Una ruta local, o un build de desarrollo que solo tiene el CLI, no se pueden instalar en CI: en ese caso el flujo usa la versión publicada a la que corresponden (`0.7.7-dev.…` pasa a ser `^0.7.7`), y el comando lo avisa.

## Si usas un simulador o un emulador

El job tiene más trabajo antes de llegar a lynkeus: compilar el build de depuración, encender el dispositivo virtual, instalar la app y abrirla. Eso depende de tu proyecto y de tu sistema de CI. Lo que Lynkeus necesita saber es poco:

- **Solo builds de depuración.** En iOS, además, la Nueva Arquitectura. En Android, la app debe ser depurable; de lo contrario el agente se niega a funcionar.
- **Un dispositivo virtual, o un teléfono Android.** El CLI busca un simulador o un emulador encendido; un teléfono Android que `adb devices` lista funciona igual. Un iPhone físico no está soportado.
- **La app es quien se conecta.** Marca a `localhost:8123` en el simulador de iOS y a `10.0.2.2:8123` en el emulador de Android. Durante los primeros 3 segundos reintenta cada 100 ms; después espacia los intentos hasta un máximo de 1,5 segundos. No hay que abrir ningún puerto hacia la app.
- **El token se escribe en el bundle.** En una app de React Native lo escribe el plugin `lynkeus-agent/babel` cuando Metro transforma el código, así que el paso que arranca Metro necesita `LYNKEUS_TOKEN` con el mismo valor que el paso que ejecuta los casos. En Expo, la variable de la app es `EXPO_PUBLIC_LYNKEUS_TOKEN`. Un bundle de producción nunca recibe el token.
- **Un token vacío apaga el agente.** Si la app pasa un token y le llega vacío, el agente no arranca y lo dice en el log de la app: `lynkeus: the app passed a token and it is empty`. En el job se ve como una app que nunca se conecta.

Con la app instalada, el comando cambia poco:

```bash
npx lynkeus case run --launch --app com.example.myapp --out run --screenshots --push
```

`--launch --app <bundleId>` reinicia la app antes de conectarse. Aquí `--screenshots` sí produce una imagen por paso. `--video` también filma cada caso: en un simulador con `xcrun simctl io recordVideo` y en un emulador con `adb shell screenrecord`, que se corta a los 3 minutos.

## Cómo funciona

`case run --host` lanza el host como un proceso hijo y espera a que diga que está listo, hasta 180 segundos. El host renderiza tu app en Node con React Native Testing Library; el agente que vive dentro marca hacia afuera igual que en un dispositivo, y a partir de ahí todos los comandos funcionan sin cambios. Al terminar, `case run` detiene el host y el comando de fixtures.

## Problemas frecuentes

**`the host did not come up within 180 s: …` o `the host failed to start: …`.** Lo que sigue a los dos puntos son las últimas líneas del host. Casi siempre es un módulo nativo sin doble de prueba. Ejecuta `npx lynkeus headless doctor` en tu máquina; para un error de jest que no reconoces, `npx lynkeus headless doctor --explain "<primera línea>"` lo traduce a su causa habitual.

**La app nunca sale de la pantalla de inicio.** Además del módulo nativo faltante, hay otra causa propia de CI: Node resuelve `localhost` a IPv6 mientras tu backend escucha en IPv4. Usa `127.0.0.1` en la dirección del backend.

**Un cambio en una variable de entorno no tiene efecto.** Si tu configuración de babel incrusta las variables de entorno, la caché de transformaciones de jest conserva el primer valor que vio. Borra el directorio de caché al que apunta tu configuración de jest, o no lo guardes entre ejecuciones.

**El host rechaza las peticiones al backend.** Con la red real activada, el host solo permite los destinos de `networkHosts`, que por defecto son los locales. Es deliberado: evita que una suite automatizada termine apuntando a producción. El backend del job debe estar en `127.0.0.1` o `localhost`.

**El host no arranca y pide el token.** `headless start` se niega a correr sin `LYNKEUS_TOKEN`. Revisa que el secreto esté expuesto en ese paso.

**La memoria en suites largas.** El host sin pantalla borra cada 10 segundos lo que los `jest.fn()` de los mocks registran de sus llamadas, que era casi todo lo que hacía crecer su heap. Lo que queda crece despacio, y `case run --host` lo vigila: antes de cada caso le pregunta al host cuánto heap usa y lo arranca de nuevo pasado el 60 % de su límite (`--host-heap` cambia el porcentaje). Si el host muere en un caso, también se arranca otro para el siguiente: ese caso falla, con la causa en sus razones, pero no arrastra a todos los demás con `No app attached`. `npx lynkeus call memory` informa cuánto lleva.

**Un caso falla porque otro cambió algo global.** Con `--jobs`, los casos comparten el backend. Márcalo con `exclusive: true`.

**Dos ejecuciones pelean por el puerto.** En un runner compartido, fija `LYNKEUS_PORT` con un valor distinto en cada job, tanto para el host como para quien lo maneja.

## Siguientes pasos

- [Reportes](/es/guides/reports/): qué muestra el enlace que deja el job.
- [Tests intermitentes](/es/guides/flaky-tests/): qué hacer cuando un caso pasa en el reintento.
- [Trazas del backend](/es/guides/backend-traces/): agregar al reporte lo que hizo el servidor.
- [Variables de entorno](/es/reference/environment-variables/): todo lo que puede configurar un job.
