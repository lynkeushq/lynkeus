---
title: Solución de problemas
description: Los fallos más comunes al usar Lynkeus, ordenados por síntoma, con su causa y su arreglo.
---

Esta página está ordenada por lo que ves, no por lo que lo causa. Busca tu síntoma o el texto del error, y encontrarás por qué ocurre y cómo se arregla. Los mensajes de error se citan tal como los imprime la herramienta, en inglés, para que puedas buscarlos.

Antes de leer más, ten presente que Lynkeus ya intenta responder la pregunta por ti. Después de un `press`, `wait`, `type`, `swipe` o `nav` que falla, imprime un bloque `why:` con lo que encontró. La [primera sección](#qué-dice-lynkeus-why) explica cómo leerlo.

## Qué dice `lynkeus why`

`lynkeus why` lee tres cosas (la pantalla, las últimas peticiones y la traza) y les aplica una serie de reglas. Puedes ejecutarlo en cualquier momento, y es más preciso si le dices qué buscabas:

```bash
npx lynkeus why '#pay-button'
npx lynkeus why --route Checkout.Confirm
```

Cada línea de su respuesta corresponde a una regla. Esta tabla dice qué significa cada una y qué hacer.

| El mensaje empieza con | Qué pasó | Qué hacer |
|---|---|---|
| `the screen is empty and has no route` | Un componente lanzó un error al renderizar y se llevó todo el árbol. Si la traza registró el error, el mensaje lo incluye. | Reinicia la app con `lynkeus call reset` y busca el error de render en el log del host. |
| `every request answered 401` | La sesión ya no existe: alguien cerró sesión, hubo un `reset`, o la credencial se revocó en otro lado. | Vuelve a iniciar sesión antes de seguir. |
| `the backend refuses … with 403` | El backend rechaza la petición por el estado de la cuenta o por un permiso. No es un problema de la pantalla. | Revisa qué espera el test de ese usuario. |
| `the backend answered 5xx on …` | Un error del servidor, no de la app. | Reprodúcelo con `curl` antes de tocar el test. |
| `a request answered 429` | El backend está limitando la frecuencia de peticiones de este cliente. | Espacia las ejecuciones o sube el límite en tu entorno local. |
| `the host broke a render loop` | El host cortó un ciclo de renders sin fin: un componente cuyo efecto y cuyo store se alimentan entre sí. La pantalla queda inservible hasta un `reset`. | Corrige el componente que nombra el mensaje. |
| `… is in the tree but not presented` | El elemento está montado, pero algo lo oculta: una pantalla que la app no muestra, un cajón cerrado o una hoja abierta encima. La nota del paso lo indica como `found, hidden (a11y)`. | Abre lo que lo contiene (el cajón, la pestaña) o cierra lo que esté encima. |
| `… is on the screen but covered` | Hay una hoja o una capa sobre el elemento. | Ciérrala, o pulsa lo que lo tapa. |
| `… is on the screen but disabled` | Un formulario todavía no es válido, o hay en curso una petición de la que el control depende. | Completa lo que falta, o espera la petición. |
| `"…" is not on screen; "…" is (the text may have changed)` | El texto que buscas no está, pero hay uno parecido: difiere en la redacción, en un acento o en las mayúsculas, o alguien cambió el texto de la app. Si hay cambios sin commitear que lo quitaron, una segunda línea dice en qué archivo y línea. | Corrige el texto del objetivo, o usa un `testID`. |
| `"…" is not on screen, and no file of the app's source holds it: the text was likely renamed` | El texto que buscas se parece demasiado poco a lo que hay en pantalla como para ser un error de tipeo, y ningún archivo versionado de la app lo contiene, ni siquiera las traducciones. O le cambiaron el nombre, o viene del backend. La línea sugiere qué textos de la pantalla podrían ocupar su lugar. Si además la app registró un error en segundo plano, aparece después y como ruido probable, no como la causa. | Compara el texto del caso con los textos actuales de la app. |
| `"…" is not on screen, but others of its kind are (…)` | En pantalla hay elementos como el que buscas (tarjetas de productos, filas de una lista): los datos llegaron y se muestran, pero el caso apunta a otro elemento que el que está. Aparece antes que cualquier cosa que haya registrado la app, y en lugar de culpar al cuerpo de la respuesta. | Revisa cuál elige el caso: `nth`, `within`, un filtro, el orden. |
| `… is not on screen; nearest there: …` | Nada explica mejor que falte el objetivo de un `press`, `wait`, `type` o `see`, así que se nombran los controles que comparten palabras o letras con él; si ninguno se le parece, los primeros controles de la pantalla (`its controls are: …`). | Actualiza el paso para que apunte al control que quiere. |
| `"…" is not on screen; file:line changed it in the working tree` | Un cambio sin commitear quitó ese texto y en pantalla no hay nada parecido. | Revisa el cambio y después actualiza el caso o la app. |
| `the list shows N near matches and yours is not among them` | Los datos acumularon elementos parecidos y la lista está recortada. | Busca por algo único, o limpia los datos. |
| `the app was on X and moved to Y` | La app llegó a la ruta que esperabas y después se fue: una redirección, una barrera, un modal. | Mira el orden en `lynkeus trace`. |
| `N request(s) still in flight when the command gave up` | La pantalla no había terminado de cargar. | Dale más tiempo con `--timeout`, o espera la petición que necesita. |
| `no request left the app while this ran` | No se pidió nada. | Comprueba que el usuario tenga sesión y que la app hable con el backend correcto. |
| `N request(s) were refused by the host` | El host sin pantalla bloqueó peticiones a servidores que no están permitidos. | Si la pantalla necesita alguno, permítelo en `networkHosts` o simúlalo con `lynkeus mock`. |
| `this host has no network: … never left it` | Lynkeus FastSim solo deja salir peticiones a esta máquina (`localhost`, `127.0.0.1`, `10.0.2.2`). La petición a cualquier otro servidor no sale nunca; la app recibe `network error or aborted` y el log del host la marca `(offline)`. No es una caída del servidor ni de tu conexión. | Simula la respuesta en el caso con `app.mock: { route: "GET /api/products", body: {...} }`. |
| `the last command that failed was …` | Ninguna otra regla explicó el fallo; este es el último error registrado. | Parte de ese error. |
| `nothing in the evidence explains it` | La pantalla, las peticiones y la traza se ven normales. | Lee la pantalla con `lynkeus screen` y compárala con lo que esperabas. |

Las reglas sobre el backend (`401`, `403`, `5xx` y `429`) leen solo lo que respondió el servidor. Una petición a la que contestó un `app.mock`, o cuya respuesta perdió, está marcada `mocked` (en `lynkeus requests` y en `lynkeus trace` se lee `(mocked)`), y `why` no la usa: un 500 que puso el propio caso ya no se lee como «un error del servidor, no de la app», ni te manda a reproducir con `curl` lo que el caso mismo hizo.

En `lynkeus session`, el mismo diagnóstico viaja en el campo `why` de la respuesta. En un caso, queda en el reporte bajo el paso que falló.

## El driver no se conecta con la app

### `No app attached on 127.0.0.1:8123 within 15000ms`

**Qué ves.** Cualquier comando espera unos segundos y termina con `No app attached on 127.0.0.1:8123 within 15000ms. Is a dev build running with <Lynkeus>?`

**Por qué pasa.** La app es la que se conecta al driver, no al revés. Busca al driver en `localhost:8123` en iOS y en `10.0.2.2:8123` en el emulador de Android, y reintenta mientras nadie contesta: cada 100 ms durante los primeros 3 segundos, y después a intervalos crecientes hasta 1,5 segundos. Este error significa que en todo ese tiempo ninguna app se presentó.

**Cómo se arregla.** Revisa estas causas, en este orden:

1. **El build no es de depuración.** El agente solo existe en builds de depuración. Un build de producción no lo contiene.
2. **`enabled` es falso en este entorno.** Si condicionaste el agente a tu entorno (`enabled: enabledByDefault() && config.ENV !== 'prod'`), comprueba que la condición se cumpla en el build que estás corriendo. Si condicionas solo a `__DEV__`, el agente queda apagado en Lynkeus FastSim, que corre un bundle de release.
3. **El token llegó vacío a la app.** El agente queda apagado y la app lo dice en su log. Está más abajo: [el log dice que el token está vacío](#la-app-registra-lynkeus-the-app-passed-a-token-and-it-is-empty).
4. **El token no coincide.** El token que recibió la app tiene que ser el que lee el CLI: `LYNKEUS_TOKEN` si está definida y, si no, el de `.lynkeus/token`. En una app de React Native es el valor con el que se empaquetó el bundle, y Metro necesita `--reset-cache` después de un cambio. Si difieren, la app rechaza al driver en silencio, y el síntoma es exactamente este error.
5. **Los puertos no coinciden.** Si definiste `LYNKEUS_PORT` o `port` en la configuración, la app tiene que haber recibido el mismo puerto al montar el agente.
6. **La app tarda en arrancar.** Dale más tiempo con `--attach-timeout 60000`, o con `attachTimeout` en la configuración.

Para descartar que la app haya quedado en mal estado, vuelve a abrirla antes de conectar:

```bash
npx lynkeus screen --launch --app com.example.myapp
```

:::note[En Expo]
Hay dos causas propias de Expo. El agente no funciona en Expo Go, porque tiene código nativo: hace falta un development build. Y la app lee el token de `EXPO_PUBLIC_LYNKEUS_TOKEN`, no de `LYNKEUS_TOKEN`; las dos variables tienen que tener el mismo valor. Ver [Expo](/es/platforms/expo/).
:::

:::note[Dispositivos físicos]
Un teléfono Android por USB funciona como un emulador (ver [Android](/es/platforms/android/)). Un iPhone físico no está soportado: el CLI busca un simulador encendido, y todo lo que hace desde afuera pasa por `simctl`.
:::

### La app registra `lynkeus: the app passed a token and it is empty`

**Qué ves.** El CLI no encuentra la app, y en el log de la app aparece una línea que empieza con `lynkeus: the app passed a token and it is empty, so the agent stays off`.

**Por qué pasa.** El punto de entrada lee `process.env.LYNKEUS_TOKEN` y nada puso un valor ahí. React Native no le da a la app ningún entorno, así que dentro de un bundle esa expresión vale `undefined` mientras algo no la reemplace. Ante un token que se pidió y no llegó, el agente queda apagado en lugar de atender a quien se conecte.

**Cómo se arregla.** En una app de React Native:

1. Agrega `'lynkeus-agent/babel'` a los plugins de `babel.config.js`. `npx lynkeus init` lo hace por ti.
2. Arranca Metro con `LYNKEUS_TOKEN` definida, con el mismo valor que lee el CLI.
3. La primera vez, y cada vez que cambies el valor, arranca Metro con `--reset-cache`. Metro guarda lo que ya transformó.

```js title="babel.config.js"
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: ['lynkeus-agent/babel'],
};
```

```bash
LYNKEUS_TOKEN=un-secreto-local npx react-native start --reset-cache
```

En Expo no hace falta el plugin: la variable de la app se llama `EXPO_PUBLIC_LYNKEUS_TOKEN`, y tiene que estar definida donde arranca el servidor de desarrollo.

El plugin no escribe nada en un bundle de producción. Es deliberado: el secreto de tu máquina no tiene lugar en un build de producción.

:::note[Desde 0.3.0]
Este comportamiento llega con la versión 0.3.0. Antes, un token vacío se trataba como "sin token" y el agente atendía a cualquier proceso que se conectara, sin avisar.
:::

### `No booted simulator. Boot one first.`

**Por qué pasa.** Nombraste un dispositivo, con `--device`, `LYNKEUS_DEVICE` o `device` en la configuración, y no hay ningún simulador encendido que coincida. La variante `No booted simulator matching "<nombre>".` dice cuál buscó.

**Cómo se arregla.** Enciende el simulador, o corrige el nombre. Acepta el UDID o una parte del nombre.

### `Port 8123 is already taken`

**Qué ves.** `Port 8123 is already taken: another Lynkeus run is probably still driving the app there. Stop it, or use another port (LYNKEUS_PORT, --ports).`

**Por qué pasa.** Otro proceso de Lynkeus sigue escuchando en ese puerto: una sesión abierta, un `lynkeus mcp`, una ejecución anterior que no terminó. Dos drivers no pueden compartir un puerto, porque la app quedaría en manos del primero al que se conecte y los pasos de dos ejecuciones se mezclarían.

**Cómo se arregla.** Detén el otro proceso. Si de verdad necesitas dos ejecuciones a la vez, dale a cada par su propio puerto: `LYNKEUS_PORT` en el driver y en el host, o `--ports` en `case run --jobs`.

`lynkeus status` dice qué proceso tiene el puerto (lo averigua con `lsof` y `ps`). Si es Lynkeus, también dice qué versión es y de qué proyecto: `✗ port 8123 is taken by pid 13646 (npm exec lynkeus@0.7.6 mcp): Lynkeus 0.7.6 for another project, /Users/yo/app-vieja. …`. Con eso sabes qué detener (`kill 13646`) sin buscarlo a mano.

Un servidor que quedó de otro proyecto no puede manejar tu app. Cada proyecto tiene su propio `.lynkeus/token`, y antes de atender nada la app y el driver se demuestran mutuamente que conocen el mismo token. Si los tokens no coinciden, el driver corta la conexión apenas la app presenta su prueba, y la app corta la de un driver cuya prueba no cierra. Tu app sigue intentando hasta que el puerto quede libre, y deja una sola advertencia en su log: `lynkeus: the driver at ws://localhost:8123 does not hold this app's token…`.

Con `--host-command`, `case run` revisa los puertos de `--ports` antes de arrancar ningún host. Si alguno ya tiene a otro proceso escuchando, se niega con `port 8123 is already in use by another process …`: los hosts se conectarían a ese otro driver y la ejecución esperaría una app que nunca le llega. `lynkeus ci` no se detiene ahí: salta el puerto ocupado, toma el siguiente libre y avisa cuáles usa.

### Se conectó una app con el token de otro proyecto

**Qué ves.** `status` dice `✗ an app is attached (port 8123): one dialed in with another project's token and was refused`. Los demás comandos terminan con algo como `An app (Other App on ios) dialed in 3 times with another token and was refused…`, con el nombre que la app dice tener. Esa app no le impide la entrada a la de este proyecto: cuando la tuya se conecta, queda conectada.

**Por qué pasa.** Llegó una app al driver, pero el token con el que se presentó no es el de este proyecto. Puede ser el development build de otro proyecto, o un bundle armado antes de que cambiara el token de este.

**Cómo se arregla.** Abre el development build de este proyecto. Si ya es ese, reinicia Metro con `--reset-cache` para que el bundle tome el token de `.lynkeus/token`.

### Una advertencia sobre versiones distintas

**Qué ves.** Al conectarse, el CLI avisa: `The app runs lynkeus-agent 0.2.0, this CLI is Lynkeus 0.4.0: they can misread each other without an error.`

**Por qué pasa.** La versión de `lynkeus-agent` compilada en la app no es la del CLI. Los dos pueden entenderse mal sin que aparezca ningún error; por ejemplo, escribir en un campo que no es.

**Cómo se arregla.** Instala en la app la misma versión de `lynkeus-agent` que la del CLI y vuelve a compilarla. La alternativa es usar la versión del CLI que corresponde al agente.

### La app no compila después de agregar el agente

**Qué ves.** En Android, la compilación se corta con `Execution failed for task ':lynkeus-agent:compileDebugKotlin'`, y más arriba aparece un error en `LynkeusModule.kt`, como `Function invocation 'getCurrentActivity()' expected`. En iOS, Xcode dice `Unable to load contents of file list: '…/Pods-<App>-frameworks-Debug-input-files.xcfilelist'` o falla dentro del pod `LynkeusAgent`.

**Por qué pasa.** `lynkeus-agent` tiene código nativo que se compila dentro de tu app, contra la versión de React Native que usa. Una versión nueva de React Native puede cambiar algo que el agente necesita: pasó con la 0.88, que no compila con agentes anteriores a la 0.7.7. Antes de publicar cada versión, el agente se compila contra React Native 0.76 y contra la última que haya salido, y esa comprobación se repite todas las semanas. En iOS, el error de la lista de archivos indica que los Pods no están instalados o quedaron viejos respecto del `Podfile`.

**Cómo se arregla.** Busca el primer error del log de compilación; la última línea casi nunca dice la causa.

- En Android, actualiza `lynkeus-agent` y `lynkeus` juntos a la última versión, ejecuta `cd android && ./gradlew clean` y vuelve a compilar.
- En iOS, ejecuta `cd ios && bundle exec pod install` (o `pod install` si no usas Bundler) y vuelve a compilar.
- No hay soporte para React Native anterior a la 0.76 ni para apps con la Nueva Arquitectura desactivada.

Si con el agente más nuevo sigue fallando, escribe a [admin@lynkeus.io](mailto:admin@lynkeus.io) con ese primer error y lo que imprime `npx react-native --version`. Un parche local al agente (con `patch-package`, por ejemplo) sirve para salir del paso, pero quítalo cuando una versión traiga el arreglo.

### `init` no pudo instalar `lynkeus-agent` porque la versión está en cuarentena

**Qué ves.** `could not install lynkeus-agent with \`yarn add lynkeus-agent@…\`: … are quarantined; the project's package manager holds back releases newer than its minimum age`.

**Por qué pasa.** El proyecto le pide a su gestor de paquetes que no instale versiones más nuevas que cierta antigüedad (`npmMinimalAgeGate` en Yarn, `minimumReleaseAge` en pnpm y Bun, `min-release-age` en npm), y la versión de Lynkeus que usas es más reciente. Con una prerelease pasa siempre.

**Qué hacer.** El mensaje dice qué excepción acepta tu gestor. En Yarn, agrega `npmPreapprovedPackages: ["lynkeus-agent", "lynkeus-headless"]` a `.yarnrc.yml`, o instala una sola vez salteando el control: `YARN_NPM_MINIMAL_AGE_GATE=0 yarn add lynkeus-agent@<versión>`. Después corre `lynkeus init` otra vez, porque el agente no se monta hasta que está instalado. La otra salida es usar una versión de Lynkeus más vieja que ese límite, con la CLI y el agente en la misma versión. `headless init` se topa con lo mismo al instalar `lynkeus-headless`.

### Las comprobaciones de requests y los mocks no ven nada en una app con un cliente HTTP nativo

**Qué ves.** `app.see { request: … }` falla con `not requested since the step before began`, `why` dice que no vio ningún request y `status` nombra un cliente HTTP nativo del que depende la app.

**Por qué pasa.** Algunas apps mandan sus requests desde código nativo, con un paquete de cliente HTTP nativo (`react-native-ssl-pinning`, o el cliente de red propio de la app), en lugar de `fetch` o `XMLHttpRequest`, que es donde mira Lynkeus. En un build de desarrollo, `lynkeus-agent` 0.7.7 o posterior también observa los clientes HTTP nativos: un módulo cuyo nombre indica HTTP (`HttpClient`, `ApiClient`, `NitroFetch` y similares) o que aparece en `cases.nativeHttp`, y solo las llamadas que mandan un request (un verbo, una subida, una descarga), nombran una URL y devuelven una Promise; las llamadas de configuración del cliente y su módulo de WebSocket no se tocan. Esos requests aparecen como cualquier otro, marcados con el método del módulo que los mandó (`via ApiClient.get`). Ningún otro módulo nativo se toca.

**Cómo se arregla.** Actualiza `lynkeus-agent` y vuelve a compilar la app. Para que `app.mock` responda los requests de un cliente nativo, indica la forma de su respuesta en [`cases.nativeHttp`](/es/reference/configuration/#casesnativehttp). Si un mock coincide con un cliente que no tiene forma configurada, el paso falla y lo dice.

## Una pulsación no hace nada

**Qué ves.** `lynkeus press` termina sin error, o falla, y la app no reacciona.

**Por qué pasa.** Casi siempre el elemento no está donde un dedo lo alcanzaría. Lee la pantalla primero:

```bash
npx lynkeus screen
```

Cada línea del listado muestra el estado del elemento:

| Marca | Qué significa | Qué hacer |
|---|---|---|
| `~covered` | Un toque en su centro caería sobre otra cosa. | Cierra lo que lo tapa. |
| `~system` | Texto de una alerta del sistema o de una hoja nativa que está delante de la app; no es de la app. | Pulsa su botón por su texto. Mira [Hay una alerta del sistema delante de la app](#hay-una-alerta-del-sistema-delante-de-la-app). |
| `!disabled` | El control no responde a toques. | Completa el formulario o espera la petición de la que depende. |
| `~inert` | Él o un ancestro tiene `pointerEvents: 'none'`. | Apunta al control que lo contiene. |

Puede ocurrir también que el elemento no esté en el listado. El encabezado cuenta lo que quedó fuera, por ejemplo `3 hidden: 3 behind-overlay`, y `lynkeus screen --all` lo muestra. Esos elementos están en el árbol, pero pertenecen a una pantalla que la app no presenta: la que quedó debajo de un modal, o la de otra pestaña.

Los errores correspondientes son:

- `No element matches {"testId":"…"}`: no hay ningún elemento así en el árbol.
- `No element matches {"text":"…"}: one is in the tree but not presented (a11y)`: hay uno, pero oculto, por ejemplo detrás de un cajón abierto o de otra pantalla.
- `No element matches {"text":"…"}: it was on screen 120 ms before, and left while the press waited for it to hold still`: estaba, pero la lista siguió deslizándose (o una animación lo sacó) mientras el toque esperaba que se quedara quieto. En un dispositivo, el toque vuelve a desplazarse hasta él una vez antes de rendirse. `wait` con `scroll` ya no termina mientras la lista que movió sigue en movimiento, así que el toque que viene después lo encuentra donde lo vio.
- `{"testId":"…"} is not presented (behind-overlay)`: existe, pero no se está mostrando. Entre paréntesis va el motivo.

**Una comparación útil.** `--js` llama al `onPress` de React en lugar de sintetizar un toque. Si con `--js` funciona y sin él no, el control existe y algo se interpone entre el dedo y él. Es un diagnóstico, no un arreglo: un test que solo pasa con `--js` no está probando lo que haría un usuario.

### No se llega a un elemento que está en otra página de un pager o un carrusel

**Qué ves.** Un error que termina así: `it is on another page of a pager (tabs or a carousel swiped sideways a page at a time), and turning the pager 2 pages towards it did not bring it; open that page first: press its tab, or drag across the pager itself (app.swipe: { from: "340,212", to: "60,212" }) once per page`.

**Por qué pasa.** El elemento está montado en una página de un pager horizontal (`pagingEnabled`, un `ViewPager`) que quedó a un costado. En FastSim y en dispositivos, `app.press` y `app.wait { scroll: true }` ya se ocupan de eso: primero recorren la página actual, porque el mismo control puede estar más abajo, y después arrastran el pager de a una página hacia el objetivo, hasta 10 veces, y lo tocan cuando entra en la ventana. Si igual ves el error, esos arrastres no lo trajeron: el pager no responde al dedo (cambia de página solo con un botón, o tiene el gesto desactivado) o se terminó antes de la página del objetivo. Un `app.swipe` con `target` o con `direction` arranca sobre ese objetivo o en el centro de la pantalla, que puede ser otra vista desplazable (el pager de las pestañas, por ejemplo), y termina en otra pantalla.

**Qué hacer.** Si hay pestañas sobre el pager o un botón de siguiente, tócalo. Si no, arrastra sobre el propio pager con las coordenadas que da el mensaje, una vez por página, y después toca:

```yaml
- app.swipe: { from: "340,212", to: "60,212" }
- app.press: "#card-offers-slide"
```

Las coordenadas van por la fila del medio del pager, de cerca de un borde a cerca del otro, y valen para el tamaño de pantalla de esa corrida. En otro tamaño, `lynkeus screen` muestra dónde queda el pager.

### `the app is gone (crashed or closed)` justo después de reiniciar o recargar la app

**Qué ves.** Un `wait` o un `press` falla enseguida con `the app is gone (crashed or closed): it disconnected 20.7 s ago and has not dialed back in`, mientras la app todavía está cargando.

**Por qué pasa.** La conexión de la app se cerró y no volvió a llamar. Una app que acaba de irse tiene 10 segundos para volver. Si fue Lynkeus quien la reinició (`app.relaunch`, el reinicio antes de un caso, traerla al frente), los comandos siguientes esperan hasta 60 segundos. Pasados los 10 segundos, Lynkeus le pregunta al simulador o al emulador si el proceso de la app sigue vivo: si sigue, la app está cargando su JavaScript (un Fast Refresh, una app de desarrollo que baja el bundle de Metro) y el comando la espera, hasta 60 segundos desde que se fue. Solo falla como `gone` una app cuyo proceso ya no existe.

**Cómo se arregla.** Si dice `the app is still running but its JavaScript has not attached again`, mira Metro y la app: un bundle que sigue compilando, una pantalla roja o una recarga con un bundle sin el agente. Si dice que la app se fue, se cerró o falló: ábrela de nuevo, o usa `lynkeus launch`.

### Hay una alerta del sistema delante de la app

**Qué ves.** El encabezado termina en `+system` y una línea que empieza con `!` avisa que delante de la app hay una vista que la app no dibujó. Pulsar un control que quedó debajo falla con `… is under a view the app did not draw`, en lugar de tocar la app por detrás de la alerta.

**Por qué pasa.** Se está mostrando algo que no sale del árbol de React de la app: un `Alert.alert`, la hoja de un SDK nativo, un pedido de permiso, o el "¿Guardar contraseña?" que iOS muestra cuando un formulario con contraseña desaparece de la pantalla. Si esa vista vive en el proceso de la app, Lynkeus lee lo que dice y lo lista con `~system`.

**Cómo se arregla.**

- Si su texto aparece en el listado, pulsa el botón por su texto, como lo haría una persona: `lynkeus press "Ahora no"`. Para quitarla en cualquier paso de cualquier caso, agrégala a [`cases.interruptions`](/es/reference/configuration/#casesinterruptions): en `see` su texto, en `do` la pulsación.
- Si la línea dice que la dibuja otro proceso (así lo hace iOS con "¿Guardar contraseña?"), nada desde dentro de la app puede leerla ni tocarla. Vuelve a abrir la app, o respóndela en el dispositivo. Para que una suite no se la cruce, inicia sesión con un comando de la app (`qa.register`) en lugar del formulario.
- iOS muestra esa hoja un momento después de que el formulario desaparece, así que puede aparecer dentro del caso siguiente, después de su propio `reset` o cierre de sesión. Si el caso todavía no pulsó, escribió ni deslizó nada y un paso cae debajo de una vista que dibuja otro proceso, Lynkeus vuelve a abrir la app, repite los pasos anteriores (comandos de la app, mocks, esperas), reintenta el paso y lo avisa. Si el pedido de guardar la contraseña muestra su texto, lo responde con "Ahora no". Cada cosa pasa como mucho una vez por caso, en un simulador o un dispositivo; si el caso ya tocó la app, el paso falla como antes, porque volver a abrirla perdería dónde estaba.
- Un pedido de permiso que el sistema muestra al abrir la app, como el de notificaciones de iOS o de Android, deja la app inactiva, y sus botones no están en ningún árbol que Lynkeus lea: `press "Don't Allow"` responde `No element matches`, ahora con esta explicación. En Android el pedido es una actividad aparte, así que la app no queda inactiva sino que pasa a segundo plano; si un caso falla con el pedido delante, el error dice que había un pedido de permiso de Android encima. Si lo que está delante es otra cosa, el fallo nombra la ventana que tiene el foco (`in front: com.android.settings/…`), y si el paso no guardó captura agrega una foto del dispositivo, que queda en `.lynkeus/runs/away/`. Respóndelo antes del caso: `lynkeus os permissions grant notifications` en Android (el permiso queda hasta que se reinstale la app o se borren sus datos), y `grant camera`, `photos`, `location` y similares en los dos. El simulador de iOS no puede responder de antemano el pedido de notificaciones: respóndelo una vez, y queda guardado hasta que se borre la app. Si tienes [AXe](https://github.com/cameroncooke/AXe) instalado (`brew install cameroncooke/axe/axe`), `press "Allow"` lo responde en el simulador. Lynkeus usa tu `axe` solo para eso: cuando un press por texto falla porque hay un aviso del sistema encima. Sin AXe, respóndelo a mano en el simulador. Si la app lo pide al abrirse y cada instalación nueva se lo vuelve a encontrar, haz que en un build de QA no lo pida: con un comando que registre (`qa.register`) o con un flag de depuración que lea, así los casos nunca se lo cruzan.
- En un build de desarrollo con expo-dev-client, esa misma línea en el primer arranque suele ser la hoja de bienvenida del menú de desarrollo de Expo ("This is the developer menu… Continue"), que se dibuja de forma nativa, fuera de React. `lynkeus setup` la marca como vista después de un build nuevo y vuelve a abrir la app sin ella. Si no usaste `setup`, `lynkeus status` la marca como vista en cada simulador y emulador encendido, y la app ya no la muestra la próxima vez que arranque.

El aviso de desarrollo de React Native ("Refreshing...", "Loading from Metro..."), que una app de desarrollo o el Expo dev client muestran arriba mientras Metro manda código nuevo, no es una vista del sistema: Lynkeus reconoce su ventana por la clase que atiende sus toques y la deja fuera, e `idle` (y con él cada captura de una ejecución) espera a que desaparezca. Una app compilada con un `lynkeus-agent` anterior la sigue mostrando como `+system` hasta que la vuelvas a compilar.

### Un toque mandó la app a segundo plano

**Qué ves.** `press` responde `! the app went to the background: it opened https://…, and the browser is in front`, o `screen` empieza con esa línea.

**Por qué pasa.** El control abrió un enlace u otra app. Lo que lista el agente desde entonces es el árbol de la app, no lo que se ve en pantalla.

**Cómo se arregla.** Si el caso lo buscaba, trae la app de vuelta con `lynkeus os appstate active` y sigue. Si no, el control pulsado no es el que el caso quería.

En una corrida, el fallo lo carga el caso que dejó la app en segundo plano, y lo dice: `this case left the app in the background: a press opened https://…`. Los casos siguientes no lo heredan. Antes de empezar cada caso en un simulador, emulador o teléfono, Lynkeus trae la app al frente igual que la lanza (`simctl launch`, el intent del launcher), así que conserva su estado, y solo la relanza si no vuelve. Para eso necesita el id de la app: `app` en `lynkeus.config.json` o `--app`. `crawl` hace lo mismo después de cada toque así, y lo anota como un toque que sacó a la app.

### Un toque responde bien pero no abre nada en una pantalla recién aparecida

**Qué ves.** Apenas aparece una pantalla, un toque responde como si hubiera funcionado, pero no abre nada y el paso siguiente falla. El error de ese paso termina con `the control moved while it was pressed (from x,y to x,y): content above it was still loading`.

**Por qué pasa.** Arriba del control todavía estaba llegando contenido, como un banner, una imagen o una lista que carga después de la pantalla, y lo empujó hacia abajo justo cuando bajaba el dedo. El toque cayó donde estaba antes el control. En un dispositivo, cada toque ya espera hasta un segundo a que una pantalla que sigue cambiando se quede quieta. Pero si el diseño se mueve más tarde, o nunca se queda quieto, un control puede correrse igual debajo del dedo.

**Cómo se arregla.** En el caso, pon `app.idle` antes del toque; si el contenido llega por partes, usa `- app.idle: { quiet: 500 }`. También puedes esperar lo que empuja al control (un `app.wait` al banner). Evita las pausas fijas.

### Un navegador integrado tapa la app

**Qué ves.** Después de tocar un enlace que se abre dentro de la app (una página de "Cómo funciona", los términos), cada toque falla con `is under a view the app did not draw` y `screen` empieza con `! a view the app did not draw is in front of it`.

**Por qué pasa.** Encima de la app quedó un navegador integrado (`SFSafariViewController` en iOS, una Custom Tab en Android) o una pantalla de un SDK nativo, y la app sigue en primer plano. Lynkeus no puede leer esa vista ni tocar su botón de cerrar.

**Cómo se arregla.** En un caso, evita el control que la abre, o reinicia la app justo después (`app.relaunch`). `crawl` se encarga solo: anota ese toque como una salida de la app, la reinicia para quitar la vista y sigue desde donde estaba.

### El LogBox de React Native tapa la app

**Qué ves.** En un build de desarrollo falla un paso o un `press`, y el error termina con `React Native's LogBox is up (its full-screen inspector covers the app) with an error: "…"`; también puede aparecer al principio de `screen`. Si lo que se ve es la barra de avisos, el mensaje dice que tapa la parte de abajo de la app.

**Por qué pasa.** La app registró un error (`console.error`), falló al renderizar o lanzó una excepción sin capturar, y el LogBox lo muestra. La barra queda encima de las pestañas y de los botones de abajo; el inspector ocupa toda la pantalla, en una ventana propia. El texto entre comillas es un error de la propia app, y muchas veces es un fallo real que conviene reportar.

**Cómo se arregla.** Lo mejor es corregir el error. Si igual quieres que el LogBox no estorbe en las corridas, pon `"logbox": "dismiss"` en `lynkeus.config.json`. El agente lo cierra cada vez que aparece, y los errores que mostró siguen apareciendo entre los avisos del caso y entre los problemas del recorrido. No hace falta llamar a `LogBox.ignoreAllLogs` desde un comando de la app. Los builds de release no tienen LogBox.

### En Android, todos los controles aparecen `~covered`

**Qué ves.** En un build de desarrollo, `lynkeus screen` marca cada control como `~covered`, y un caso agota su plazo antes de cada pulsación.

**Por qué pasa.** La app se compiló antes de actualizar `lynkeus-agent`. React Native pone una capa invisible de depuración sobre todo build de desarrollo, y el agente anterior tomaba por obstáculo cualquier vista visible sobre el punto. Desde la versión 0.3.0, un control cuenta como cubierto solo por aquello en lo que un toque se detendría.

**Cómo se arregla.** Recompila la app. El arreglo vive en el código nativo, y no llega con una recarga de Metro.

## Un campo se lee vacío después de escribir en él

**Qué ves.** `lynkeus type` escribe en un campo, el texto se ve en la app, y `lynkeus screen` lo lista con `value=""`. Una afirmación sobre el valor falla. Otra forma del mismo problema: un campo con `defaultValue` sigue mostrando ese valor después de escribir otro.

**Por qué pasa.** La app se compiló antes de actualizar `lynkeus-agent`. Desde la versión 0.3.0, el valor de un campo es lo que contiene el campo nativo, y lo responde el módulo nativo. Una app compilada antes no tiene esa parte, y el agente lee el valor de las propiedades de React, como hacía hasta entonces. Un campo que la app no controla (sin propiedad `value`) no tiene ahí lo que se escribió.

**Cómo se arregla.** Recompila la app después de actualizar `lynkeus-agent`. En iOS, instala antes los pods.

## Un objetivo por texto no coincide

**Qué ves.** `lynkeus press '"Continuar"'` falla con `No element matches {"text":"Continuar"}`, y el texto está a la vista.

**Por qué pasa.** Un objetivo por texto sigue dos reglas distintas según el tipo de elemento. Un control (botón o campo) coincide por etiqueta exacta y, si no hay, por contener el texto. Un párrafo coincide solo por texto exacto. Una palabra dentro de un texto corrido nunca es un objetivo, porque un toque en el centro del párrafo caería sobre cualquier otra palabra.

**Cómo se arregla.** Pregúntale a `why`. Te dice si hay un texto parecido que difiere en la redacción, en un acento o en las mayúsculas:

```bash
npx lynkeus why '"Continuar"'
```

Cuando un caso falla en un `app.see` de un texto, `why` lo hace solo y busca el texto más cercano en esa pantalla: `"Order history" is not on screen; "Your orders" is (the text may have changed)`. Si la carpeta de la app tiene cambios sin commitear, agrega una línea con el archivo y la línea que quitaron el texto viejo, que suele ser la traducción que alguien acaba de tocar.

Si el texto cambia con el idioma o con el contenido, un `testID` es un objetivo más estable.

### Un texto se lee como una ruta

**Qué ves.** `lynkeus wait Next` termina con `Timed out waiting for Next`, y el botón "Next" está en pantalla.

**Por qué pasa.** `wait` y `see` deciden por la forma, y una palabra con mayúscula inicial es una ruta.

**Cómo se arregla.** Dale al texto comillas propias. Un objetivo entre comillas es siempre el texto que está adentro, y nunca una ruta, un índice ni un `testID`:

```bash
npx lynkeus wait '"Next"'
```

```yaml
  - app.wait: '"Next"'
```

Las comillas simples son para el shell o para YAML; las dobles son las que lee Lynkeus. Antes de la versión 0.3.0, las comillas quedaban dentro del texto buscado y el objetivo no coincidía con nada.

## Una espera se agota y la pantalla está ahí

**Qué ves.** `lynkeus wait Settings.Main` termina con `Timed out waiting for Settings.Main  (on Settings.Home)`, y la pantalla que esperabas está visible.

**Por qué pasa.** El nombre de la ruta no es el que tú crees. Sale del adaptador de navegación, y puede diferir del nombre del componente o del archivo. El final del mensaje, entre paréntesis, dice en qué ruta está la app.

**Cómo se arregla.** Lee el nombre real:

```bash
npx lynkeus screen
```

Si `screen` no muestra ninguna ruta, la app no tiene adaptador de navegación. En ese caso hay elementos, pero no rutas: espera un elemento de la pantalla en lugar de la ruta, o monta el agente con un adaptador. Los comandos `nav` y `back` fallan entonces con `No navigation adapter configured`.

## Una pantalla nunca se aquieta

**Qué ves.** `lynkeus idle` responde `idle: false` después de agotar su tiempo, y los pasos que esperan a que la app se aquiete tardan siempre lo máximo.

**Por qué pasa.** Algo en la pantalla se vuelve a renderizar todo el tiempo: una cuenta regresiva, un reloj, un indicador de carga animado desde JavaScript. Una pantalla así nunca deja de hacer commits. `idle` no lo trata como un error; lo informa.

**Cómo se arregla.** Declara esos controles en `live`, en `lynkeus.config.json`, por su `testID`. Su texto deja de contar como actividad.

```json title="lynkeus.config.json"
{ "live": ["^countdown-", "^clock$"] }
```

## No aparece el teclado en el simulador

**Qué ves.** `lynkeus type` escribe, pero el teclado del sistema no sube, y la pantalla no se acomoda como lo haría para un usuario.

**Por qué pasa.** `type` toca el campo primero, así que recibe el foco como con un dedo y el teclado debería aparecer. Cuando no aparece, el simulador está tomando las teclas del teclado de la Mac.

**Cómo se arregla.** En el simulador, desactiva I/O → Keyboard → Connect Hardware Keyboard. O desde la terminal:

```bash
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
```

## Todo va lento

**Qué ves.** Cada paso tarda más de un segundo, aunque la app responda al instante.

**Por qué pasa.** La causa habitual es lanzar un proceso del CLI por cada paso. Cada invocación paga por arrancar Node, abrir la conexión y cerrarla: alrededor de 1,5 segundos. El paso en sí cuesta unos 50 ms.

**Cómo se arregla.** Mantén una sola conexión con `lynkeus session`, o usa `lynkeus case run`, que ya lo hace.

```bash
printf '%s\n' '["press","#next-button"]' '["wait","Settings.Main"]' | npx lynkeus session
```

Si lo lento es una espera después de iniciar sesión, quien tarda es tu backend, no el agente. `lynkeus requests` muestra la duración de cada petición.

## La app muestra algo encima de todo

**Qué ves.** Una pantalla de bloqueo, un pedido de calificación o un aviso de actualización obligatoria aparece cuando quiere y los pasos fallan porque su objetivo quedó tapado.

**Por qué pasa.** Lynkeus no sabe cómo es esa pantalla en tu app, y es a propósito: no trae conocimiento de ningún producto.

**Cómo se arregla.** Depende de dónde te ocurra.

En los casos, decláralo una vez como interrupción. Lynkeus la busca antes de cada paso y ejecuta los pasos que la quitan:

```json title="lynkeus.config.json"
{
  "cases": {
    "interruptions": [{ "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }]
  }
}
```

En `smoke` y `crawl`, entrégales el objetivo que la delata y el flow que la resuelve:

```bash
npx lynkeus crawl --overlay-when '#key-1' --overlay-flow flows/keypad.json
```

### `press timed out after 20000ms and 10000ms more: …`

**Por qué pasa.** La app no contestó a tiempo, ni siquiera en la prórroga. Cuando la app podría seguir trabajando en la llamada, Lynkeus espera la mitad del timeout más (como mucho 10 s) antes de rendirse. El final del mensaje dice cuál fue el caso:

- **`nothing came from the app meanwhile, not even its heartbeat`**: el hilo de JavaScript de la app estuvo bloqueado todo ese tiempo. Lo típico es un render largo en una máquina cargada, con muchos hosts a la vez o un backend lento que manda todos los datos juntos.
- **`the app's JavaScript was free the whole time (its heartbeats came)`**: la app estaba libre, y lo que esperaba era el propio comando: que la pantalla se quedara quieta, una petición o el host.

En los dos casos el comando puede haber hecho su trabajo: el toque quizá llegó y cambió la pantalla.

**Cómo se arregla.** Antes de culpar al toque, mira en qué pantalla está la app en el paso siguiente. Si pasa con `--jobs`, baja la cantidad de hosts: un backend de desarrollo suele aguantar unas dos apps a la vez. Si el comando estaba esperando, `lynkeus requests` muestra qué petición tardó.

### Un texto cambiado sigue pasando, o se sigue viendo el viejo

**Qué ves.** Cambiaste un texto (una traducción, un valor de configuración) y el caso que comprueba el texto viejo sigue pasando. `case run` empieza con `⚠ build/i18n/en.json is older than src/i18n/en.json, and differs from it`.

**Por qué pasa.** La app lee una copia de ese archivo que genera un script, muchas veces en `postinstall`, dentro de una carpeta que git ignora. Hasta que el script vuelva a correr, la app muestra lo que dice la copia. Lynkeus compara cada copia de ese tipo que el JavaScript de la app puede leer con el único archivo versionado cuya ruta termina igual, y nombra las que son más viejas que su original y distintas de él.

**Cómo se arregla.** Corre el script que genera la copia (el `postinstall` del proyecto, o el que este llama), recarga la app y vuelve a correr el caso.

## Problemas con los casos

### `… is not a step`

**Qué ves.** `app.foo is not a step: Lynkeus has no command foo, and the project declares no macro for it`

**Por qué pasa.** El verbo empieza con `app.`, pero no es un verbo del formato, ni un comando del CLI, ni un macro de tu proyecto. Suele ser un error de tipeo, o un macro que vive en otro archivo de configuración.

**Cómo se arregla.** Corrige el nombre, o declara el macro en `cases.macros`. Si tus casos viven en otro repositorio, comprueba que `LYNKEUS_CONFIG` apunte a su configuración. `lynkeus case run --dry-run` detecta estos errores sin ejecutar nada.

Una variante es `press has no foo`: el verbo existe, pero le pasaste un parámetro que no conoce.

### Un caso se rechaza antes de empezar

**Qué ves.** La ejecución termina de inmediato, nombra uno o más fixtures y agrega `the fixtures command answers: create_user, give_points, …`

**Por qué pasa.** Antes del primer caso, Lynkeus le pregunta al servidor de fixtures qué comandos responde. Un caso que nombra uno que no está en la lista se rechaza antes de ejecutar nada. Es deliberado: la alternativa sería fallar a mitad de camino, con el backend ya modificado.

**Cómo se arregla.** Corrige el nombre del fixture en el caso, o agrégalo al servidor.

### `the fixtures command did not answer within 120000 ms`

**Por qué pasa.** El comando de fixtures recibió el paso y no escribió ninguna respuesta. O está colgado, o respondió algo que no es una línea de JSON: Lynkeus ignora toda línea de salida que no empiece con `{`.

**Cómo se arregla.** Ejecuta el comando a mano y envíale una línea para ver qué contesta. Comprueba que escriba exactamente una línea de JSON por cada línea que recibe, y que los mensajes de diagnóstico vayan a la salida de error. Si el paso es legítimamente lento, sube `cases.fixtures.timeoutMs`.

### `the fixtures command ended`

**Por qué pasa.** El proceso de fixtures terminó mientras Lynkeus esperaba su respuesta. El mensaje incluye las últimas líneas de su salida de error.

**Cómo se arregla.** Lee esas líneas: suelen ser una excepción sin atrapar. Un servidor de fixtures tiene que atrapar los errores de cada paso y responder `{"ok": false, "error": "…"}`, no terminar.

### `the fixtures server cannot serve: …`

**Por qué pasa.** El servidor de fixtures está corriendo, pero avisó que no puede trabajar; por ejemplo, porque su base de datos no responde. Lynkeus no empieza ningún caso, porque todos fallarían en su primer fixture.

**Cómo se arregla.** Resuelve lo que dice el mensaje, que viene de tu servidor.

### `no alias 'u'` y `{{u.email}} is empty`

**Por qué pasa.** Son dos problemas distintos con las referencias `{{…}}`.

`no alias 'u' (add 'as: u' to the step that creates it)` significa que ningún paso anterior guardó su respuesta con ese nombre. `{{u.email}} is empty` significa que el alias existe, pero la respuesta no tiene ese campo, o vale `null`.

**Cómo se arregla.** En el primer caso, agrega `as: u` al paso que crea el dato. En el segundo, mira qué devuelve de verdad tu fixture: el nombre del campo puede ser otro.

### Un paso aparece como `unsupported`

**Qué ves.** El paso aparece con `this host has no <comando>`, y el caso se detiene sin contar como fallido.

**Por qué pasa.** El host donde corre el caso no puede hacer ese paso. Los dos motivos habituales son pedir algo que solo tiene el host sin pantalla (`app.network`, `app.clock`, `app.scan`, `app.gallery`, o las respuestas de `app.biometrics --next`) en un simulador o un emulador, y llamar a un comando que la app no registra en ese build.

**Cómo se arregla.** No es un fallo de la app. Si el paso solo tiene sentido en un tipo de host, ponlo dentro de un bloque `on:`, para que en los demás se omita y el caso continúe:

```yaml
- on: headless
  do:
    - app.network: "off"
```

### Un caso pasa solo al segundo intento

**Qué ves.** El resumen de la ejecución marca el caso como aprobado al reintentar.

**Por qué pasa.** Un caso que falla se ejecuta una vez más antes de darse por fallido. Que pase al reintentar quiere decir que es intermitente: hay una condición de carrera en el test o en la app.

**Cómo se arregla.** No lo ignores. Ejecuta con `--once` para ver el primer fallo sin reintento, y sigue la guía de [tests intermitentes](/es/guides/flaky-tests/).

## Problemas con una ejecución larga

### `lynkeus case status` dice `stopped`

**Qué ves.** `stopped: its process (1234) is gone without finishing; 12 of 40 cases done …`

**Por qué pasa.** `case status` lee `progress.ndjson`, y la ejecución escribió eventos pero nunca `run-end`: su proceso ya no existe. Se cortó con un `kill`, se cerró la terminal o el runner la mató.

**Cómo se arregla.** Vuelve a ejecutar lo que faltó. Los casos que terminaron están en `cases.jsonl` de la carpeta de la ejecución.

### `no run here yet`

**Por qué pasa.** `case status` sin argumentos busca la última ejecución de este proyecto en `.lynkeus/last-run.json`, y todavía no hay ninguna (o estás en otra carpeta). Con una carpeta como argumento, el mensaje es `no progress.ndjson at <dir>: is it a directory case run --out wrote?`.

**Cómo se arregla.** Ejecuta `case run`, o dale a `case status` el `--out` de la ejecución que quieres ver.

### La línea de estado no aparece

**Por qué pasa.** Solo se dibuja cuando la salida de error es una terminal y la variable `CI` no está definida, y no con `--progress json` ni con `--progress none`.

**Cómo se arregla.** Sin terminal, lee `progress.ndjson` con `lynkeus case status`, o pide los eventos con `--progress json`.

### Un caso `exclusive` parece colgado

**Qué ves.** `… <id> runs alone: waiting for the cases in flight to end`.

**Por qué pasa.** Es lo esperado: con `exclusive: true`, el caso espera a que terminen los que están en curso, y mientras tanto no empieza ningún otro. Cuando termina, sigue la ejecución.

## Problemas con los reportes

### `set LYNKEUS_REPORTS_KEY to an API key of your organization`

**Por qué pasa.** `--push` y los comandos `lynkeus report` necesitan la clave de API de tu organización, y no está definida.

**Cómo se arregla.** Crea una clave en lynkeus.io, en **API keys** (se muestra una sola vez), y expórtala como `LYNKEUS_REPORTS_KEY`. `LYNKEUS_REPORTS_URL` solo hace falta para un servicio distinto de `https://lynkeus.io`.

### `--push uploads the run directory: add --out <dir>`

**Por qué pasa.** `--push` sube un directorio, y sin `--out` la ejecución no escribe ninguno. Lo mismo ocurre con `--screenshots` y `--video`, que avisan con `--screenshots and --video keep what they take in the run directory: add --out <dir>`.

**Cómo se arregla.** Agrega `--out <dir>`.

### Una ejecución con `--video` no tiene película

**Qué ves.** `⚠ --video kept no film: the app’s host does not film …`, o un reporte sin película.

**Por qué pasa.** Un host que filma lo dice al presentarse con un comando `record`, como hace Lynkeus FastSim. En un simulador de iOS, Lynkeus filma con `xcrun simctl io <udid> recordVideo`. En un emulador o un teléfono Android usa `adb shell screenrecord` y se trae el archivo al terminar el caso. El host sin pantalla no dibuja nada, así que no hay qué filmar. Una ejecución que arranca sus propios hosts (`--host`, `--host-command`) tampoco filma el simulador que esté encendido, porque no es donde corre la app. Si el host que filma está en otra máquina, la película se hace allá y el CLI la trae en trozos al terminar cada caso. En ningún caso la falta de película hace fallar el caso: simplemente queda fuera.

**Cómo se arregla.** Revisa que `xcrun` o `adb` estén en el `PATH` y que el simulador o el emulador sea el mismo al que está conectada la app. Ten en cuenta dos límites. `screenrecord` se corta solo a los 3 minutos: un caso más largo se filma en tramos de 3 minutos, que se unen con `ffmpeg` (sin volver a codificar) si está en el `PATH`. Si no está, el caso guarda `video.mp4` y a su lado los tramos siguientes (`video.2.mp4`, …), y lo avisa entre sus advertencias. Si aun así la película queda sin índice (`no index (moov)`), es que `screenrecord` no terminó en los 10 s siguientes a la orden de parar. Y el simulador solo graba un cuadro cuando la pantalla cambia, así que la película termina en el último cambio. Con un host remoto, confirma que sigue conectado hasta que termina el caso.

### `not kept on this plan: …`

**Por qué pasa.** La ejecución se subió, pero el plan de la organización no conserva algunos archivos, como los videos.

**Cómo se arregla.** No es un error: el reporte existe, con sus capturas de pantalla. `lynkeus report plan` muestra qué conserva tu plan.

### `--traces could not listen on port 4318`

**Por qué pasa.** Otro proceso usa ese puerto, a menudo un colector de OpenTelemetry que ya tenías corriendo.

**Cómo se arregla.** Elige otro puerto con `--traces-port` y apunta la variable `OTEL_EXPORTER_OTLP_ENDPOINT` de tu backend al mismo.

## Problemas con el inicio de sesión

### `your sign-in could not be renewed; run lynkeus login again: invalid_grant: …`

**Por qué pasa.** La sesión que guardó `lynkeus login` venció o se cerró, casi siempre porque hay dos copias de `credentials.json` (copiaste el archivo a otra carpeta, o corriste lynkeus con otro `XDG_CONFIG_HOME`) y una dejó inválida a la otra al renovarse.

**Cómo se arregla.** Vuelve a correr `lynkeus login` y deja un único `credentials.json`. No lo copies: usa el mismo `XDG_CONFIG_HOME` (o ninguno) en todos los procesos. En CI, contenedores y otros procesos automáticos, define `LYNKEUS_CLOUD_KEY` con una API key en lugar de llevar una copia de la sesión.

### `another lynkeus process holds …/credentials.json.lock`

**Por qué pasa.** Otro proceso de lynkeus estaba renovando la sesión y no terminó en 45 segundos. Si el proceso dueño del bloqueo ya terminó en esta máquina, o el bloqueo tiene más de 30 segundos, lynkeus lo toma por su cuenta.

**Cómo se arregla.** Vuelve a intentarlo. Si no hay ningún lynkeus corriendo, borra ese archivo `.lock`.

## Problemas con el mapa

### `No graph at …/.lynkeus/graph.json`

**Por qué pasa.** Los comandos `map show`, `map paths`, `map plan` y `map impact` leen un grafo que todavía no existe.

**Cómo se arregla.** Ejecuta `npx lynkeus map build` en la carpeta de la app.

### `map plan` no da indicaciones

**Por qué pasa.** El grafo estático solo conoce las navegaciones que pudo leer del código fuente. Una navegación que se arma en tiempo de ejecución no está ahí.

**Cómo se arregla.** Ejecuta `lynkeus crawl` desde la pantalla de partida, para sumar lo que se observa al recorrer la app de verdad, y vuelve a preguntar. `lynkeus map paths <Ruta>` muestra lo que se sabe hoy del destino.

### `map changes` no informa nada

**Por qué pasa.** Compara pantallas grabadas, y no hay ninguna. El mensaje es `(no recorded screen changes; record with 'lynkeus screen --record' or LYNKEUS_RECORD_SCREENS=1)`.

**Cómo se arregla.** Graba las pantallas con `lynkeus screen --record`, o define `LYNKEUS_RECORD_SCREENS=1` durante tus ejecuciones.

## Problemas del host sin pantalla

### `lynkeus headless needs a token`

**Por qué pasa.** `headless start` se niega a arrancar sin token. Una app alojada habla con un backend real, y sin token cualquier proceso de la máquina podría manejarla. El mensaje completo es `lynkeus headless needs a token (`lynkeus init` makes one in .lynkeus/token, or set LYNKEUS_TOKEN): …`.

**Cómo se arregla.** Ejecuta `npx lynkeus init` (o `npx lynkeus headless init`), que crea el token del proyecto en `.lynkeus/token`. En un entorno donde ese archivo no existe, como un job de CI con una copia limpia del repositorio, define la variable:

```bash
LYNKEUS_TOKEN=secreto npx lynkeus headless start
```

### `No … in …` (falta la entrada del host)

**Por qué pasa.** El host necesita un archivo de entrada que exporte tu componente `App`, y no lo encuentra. Sin `entry` ni `--entry`, usa `lynkeus.headless.tsx`, en la raíz de la app. Si una versión anterior dejó la entrada en `qa/headless.tsx` o en `<cases.dir>/headless.tsx`, la sigue encontrando ahí.

**Cómo se arregla.** `npx lynkeus headless init` lo escribe. Si lo tienes en otra ruta, indícala con `--entry` o con `entry` en la configuración.

### El host se cae con un error de jest

**Qué ves.** `headless start` termina con una traza de jest de cientos de líneas.

**Por qué pasa.** Casi siempre es una de unas pocas causas conocidas. Cuando el host se cae, las últimas líneas ya dicen cuál, bajo el título `lynkeus: what this looks like`. Para un error que copiaste de otro lado:

```bash
npx lynkeus headless doctor --explain "<primera línea del error>"
```

Estas son las causas que reconoce:

| El error contiene | Causa | Arreglo |
|---|---|---|
| `TurboModuleRegistry.getEnforcing(...): 'X' could not be found` | El módulo nativo `X` no existe bajo jest. | Simula el paquete dueño de `X` en la entrada, con `jest.mock('<paquete>', () => ({ … }))`. `lynkeus headless doctor` dice dónde se usa. |
| `"X" was not found in the UIManager` | La vista nativa `X` no tiene equivalente en jest. | Simula la biblioteca que la renderiza con un `View` común. |
| `Cannot find module 'X' from 'Y'` | `Y` importa `X`, y jest no lo resuelve. | Si `X` es un alias de ruta, agrégalo a `moduleNameMapper`. Si es un paquete nativo opcional, simúlalo en la entrada. |
| `lynkeus headless only drives a local backend; API_URL is "…"` | Una entrada escrita por una versión anterior de Lynkeus comprueba la variable de la API, y no apunta a un backend local. | Exporta la variable como `http://127.0.0.1:<puerto>/` antes de arrancar, o ejecuta `headless init --force` para una entrada sin esa comprobación (la barrera de red ya mantiene a la app lejos de los hosts que no son locales). Si la app incorpora las variables al compilar, borra también la caché de transformaciones de jest. |
| `X.y is not a function` | Un mock no implementa un método que la app llama. | Amplía el mock de `X` con `y`. Los mocks por defecto se pueden reemplazar clave por clave con `installDefaultMocks({ overrides })`. |
| `Cannot read properties of undefined (reading 'x')` | Algo que la app daba por existente no está definido. | Busca el módulo un cuadro más arriba en la traza: un mock que devuelve `{}` en lugar de la forma que la app lee, o un store sin inicializar porque un servicio falló antes. |
| `ECONNREFUSED 127.0.0.1:3000` | Nadie escucha en esa dirección. | Arranca el backend, o el driver si es la conexión del agente, y revisa el puerto. |
| `Unexpected token 'export'` o `Cannot use import statement` | jest no está transformando una dependencia. | Agrega el paquete a la lista de excepciones de `transformIgnorePatterns`. Para `lynkeus-agent` y `lynkeus-headless` hace falta `lynkeus-[^/]+`. |
| `ReferenceError: X is not defined` | `X` es un global que el entorno de jest no trae. | Defínelo en la entrada antes de cargar la app (`globalThis.X = …`), o simula el módulo que lo espera. |
| `Jest did not exit one second after the test run has completed` | Algo mantiene vivo el proceso. | En un host pensado para quedarse corriendo es inofensivo. Si no, suele ser un socket o un temporizador abierto por un mock. |

### La app no pasa de la pantalla de carga

**Por qué pasa.** Hay dos causas habituales. La primera es un módulo nativo que Lynkeus no conoce y que nadie simuló. La segunda es de red: Node resuelve `localhost` como IPv6, y tu backend escucha solo en IPv4.

**Cómo se arregla.** Para la primera, ejecuta `lynkeus headless doctor` y simula lo que falte en tu entrada; `--fix` escribe los mocks vacíos. Para la segunda, usa `127.0.0.1` en lugar de `localhost` en la dirección de tu API.

Las peticiones a servicios de terceros (un proveedor de login que baja su configuración, un SDK de analítica) no pasan la barrera de red del host. Fallan igual que en un teléfono sin conexión, con un `TypeError` que empieza con `Network request failed`, de modo que un SDK preparado para estar sin red sigue adelante. El log del host nombra una vez cada host rechazado.

### Solo en el host sin pantalla aparece «actualización obligatoria», aunque `nativeMocks` pone la versión

**Qué ves.** El caso pasa en Lynkeus FastSim. En el host sin pantalla, en cambio, la app abre una hoja que obliga a actualizar, y el backend respondió `417` o `426`.

**Por qué pasa.** La configuración de jest de tu app tiene un mock de pruebas unitarias para ese módulo, y jest lo usa antes que nada. Puede ser un archivo en la carpeta `__mocks__` junto a `node_modules`, que jest aplica a ese paquete sin ningún `jest.mock`. También puede ser una entrada de `moduleNameMapper` que manda a un mock el módulo de la app que envuelve al nativo. Ninguno de los dos lee el módulo nativo, así que la versión que fijaste en `nativeMocks` nunca llega a la app.

**Cómo se arregla.** En la mayoría de los proyectos no hay que hacer nada. Si `nativeMocks` toca un módulo que uno de esos mocks tapa, el host deja de usar el mock del paquete y carga el módulo propio de la app en vez del mock de `moduleNameMapper`, y lo avisa al arrancar. `lynkeus headless doctor` los muestra en la sección `nativeMocks the app's unit-test mocks answer first`. Una línea con ⚠ quiere decir que el host no encontró ese módulo propio: simula el módulo en la entrada del host con los mismos valores.

Cuando una ejecución en FastSim o en el host sin pantalla se frena en un `417` o un `426`, el error dice qué valores manda la app probablemente como versión, cuáles adivinó el host (vacíos, o el `9.9.9` de un sustituto) y qué entrada de `nativeMocks` los fija.

### Cambiar una variable de entorno no tiene efecto

**Por qué pasa.** Si tu configuración de Babel incorpora las variables de entorno al código, la caché de transformaciones de jest se queda con el primer valor que vio.

**Cómo se arregla.** Borra el directorio de caché al que apunta tu configuración de jest.

### El host consume cada vez más memoria

**Por qué pasa.** En ejecuciones largas, el heap de Node crece, porque cada `jest.fn()` de los mocks de la app guarda con qué se lo llamó. Desde 0.6.0 el host borra ese registro cada 10 segundos y el crecimiento que queda es lento.

**Cómo se arregla.** `lynkeus case run --host` ya vigila el heap: antes de cada caso le pregunta al host cuánto usa (una línea `host: heap … MB of … MB` en el log) y lo arranca de nuevo si pasó del 60 % de su límite; `--host-heap <percent>` cambia ese porcentaje. Si manejas el host tú mismo, `lynkeus call memory` lee el heap después de una recolección y dice dónde se detiene (`heapLimitMb`). `case run --host-command` arranca un host nuevo para cada caso.

### Los casos siguientes fallan con `No app attached`

**Qué ves.** Un caso falla porque el host se cayó (sin memoria, un fallo) y todos los siguientes fallan con `No app attached`, sin haber llegado a la app.

**Por qué pasa.** Con un host que arrancaste tú, no hay nadie que lo reinicie. Con `case run --host` sí lo hay: desde 0.6.0 revisa el host antes de cada caso y, si murió o su app dejó de contestar, arranca otro. El caso que lo perdió sigue fallando, y sus razones dicen cómo terminó el host: `during this case the host exited (…)`, con sus últimas palabras y la ruta de su log. Un host arrancado de nuevo escribe un log propio (`lynkeus-headless-<pid>-2.log` en la carpeta temporal), así que el del host muerto conserva por qué murió.

**Cómo se arregla.** Lee la razón del primer caso fallido y el log de ese host. Si es memoria, baja `--host-heap` para reiniciarlo antes.

## Notas por plataforma

### iOS

- **Hace falta la New Architecture.** El agente no funciona con la arquitectura anterior.
- **Solo builds de depuración.** La síntesis de toques usa una API privada de UIKit, envuelta en `#if DEBUG`. En un build de producción esos símbolos no existen.
- **Solo el simulador.** Un iPhone físico no está soportado: `simctl` solo maneja simuladores.

### Android

- **La app tiene que ser depurable.** El agente se niega a correr si la app no tiene `FLAG_DEBUGGABLE`.
- **Emulador o teléfono por USB.** Un teléfono que aparece en `adb devices` funciona como un emulador, sin más configuración.
- **En el emulador, la app busca al driver en `10.0.2.2`.** Es la dirección con la que el emulador llega a tu máquina. Si el driver escucha en otro lado, pásale la opción `host` al montar el agente.

### Expo

- **No funciona en Expo Go.** El agente tiene código nativo. Usa un development build: `npx expo prebuild` y después `npx expo run:ios` o `npx expo run:android`.
- **No hace falta ningún config plugin.** El módulo nativo se enlaza solo.
- **Los proyectos con expo-router no tienen `index.js`.** Hay que crear uno que monte el agente y después cargue el router, y apuntar `"main"` de `package.json` a ese archivo. Los pasos están en la [instalación en Expo](/es/getting-started/installation-expo/).
- **Las pestañas nativas no aparecen como elementos.** La barra de pestañas de la plantilla más nueva de Expo la dibuja el sistema, no React Native. Sus pestañas no figuran en `lynkeus screen` y no se pueden pulsar por nombre. Navega con `lynkeus nav <ruta>`.

### Host sin pantalla

- **Requiere Node 22 o posterior**, y usa la configuración de jest y la transformación de Babel de tu propia app.
- **Una app con expo-router** corre aquí desde 0.4.0: la entrada renderiza el enrutador con `expo-router/testing-library`. `headless init` la escribe cuando encuentra `expo-router` y una carpeta `app/` o `src/app/`; si no encuentra ni un componente `App` ni esas rutas, se detiene con `no App component found`.
- **No hay video.** `case run --video` filma solo donde el host ofrece un comando `record`, y este host no lo ofrece.
- **Una app que lee un cuerpo que no es JSON.** El host entrega ese cuerpo como un `SyntaxError` de la propia app (`error instanceof SyntaxError` es verdadero dentro del sandbox de jest), como lo haría un teléfono. Una app que lee así un 404 vacío (un `head :not_found` de Rails) ve el mismo error que en un dispositivo y no se queda reintentando la petición con la pantalla de carga.
- **No hay píxeles.** `lynkeus screenshot` y `lynkeus snapshot --pixels` necesitan un simulador. La comparación por árbol de `snapshot` sí funciona.
- **Todo lo nativo está simulado.** La cámara, la biometría y las integraciones con el sistema son mocks. Un WebView se renderiza como una caja vacía. Para probar eso, los mismos casos corren en un simulador.

## Si nada de esto ayuda

Junta estas tres salidas antes de pedir ayuda. Con ellas, casi cualquier problema se puede diagnosticar:

```bash
npx lynkeus hello           # qué dijo la app de sí misma
npx lynkeus screen --all    # qué hay en pantalla, incluido lo que no se presenta
npx lynkeus trace --last 40 # qué pasó, en orden
```
