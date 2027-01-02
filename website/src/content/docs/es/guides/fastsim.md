---
title: Correr casos en Lynkeus FastSim
description: Lynkeus FastSim corre tu app sin el simulador de Xcode ni un emulador, y mucho más rápido. Cómo pedir acceso, instalarlo y correr tus casos ahí.
---

Lynkeus FastSim ejecuta tu app de React Native sin el simulador de Xcode y sin un emulador de Android, y lo hace mucho más rápido. Lynkeus lo maneja igual que a un simulador, así que los mismos casos corren en los dos sin cambios.

Sirve sobre todo cuando una suite tarda demasiado en un simulador o cuando quieres correr muchos casos a la vez.

## Cómo conseguir acceso

FastSim en tu propia máquina no se activa por tu cuenta: Lynkeus lo habilita para organizaciones puntuales que lo piden. Si te interesa, escribe a [admin@lynkeus.io](mailto:admin@lynkeus.io). Sin FastSim, el host headless y el simulador o el emulador corren los mismos casos.

Una vez habilitado, FastSim necesita saber quién eres y poder llegar a lynkeus.io cada vez que arranca:

- En tu máquina, ejecuta `lynkeus login` una vez. Se abre el navegador, entras y eliges la organización.
- En el CI, o donde no haya navegador, define `LYNKEUS_CLOUD_KEY` con una API key de la organización que tenga permiso para FastSim. Guárdala como secreto del CI o en tu entorno, nunca en el repo.

La licencia se comprueba en línea todo el tiempo: cada host recibe un permiso atado a esta máquina para un solo arranque y se presenta en lynkeus.io al iniciar y luego cada pocas decenas de segundos. Si la licencia se revoca o vence, si desaparece la key o el asiento, o si el binario del host no es uno publicado por Lynkeus, el host se detiene con código de salida 5. No hay modo sin conexión.

## Instalarlo

Ejecuta la instalación una vez por cada plataforma que pruebes:

```bash
lynkeus fastsim install --platform ios
lynkeus fastsim install --platform android
```

Funciona en un Mac con Apple Silicon y en Linux. En Windows, ejecuta Lynkeus dentro de WSL2. Los flags están en la [referencia de comandos](/es/reference/cli/#lynkeus-fastsim-install).

## Correr los casos

FastSim corre un paquete de la app por plataforma. No hace falta armarlo a mano: si no hay ninguno, la primera corrida lo crea en `.lynkeus/fastsim-ios` (o `fastsim-android`) con el `fastsim-bundle` de la carpeta que instaló FastSim, tarda uno o dos minutos y lo avisa. También encuentra un paquete que hayas hecho tú en cualquier carpeta dentro de `.lynkeus`, o le indicas cuál con `--bundle`. Arranca Lynkeus (o el servidor MCP) con el mismo entorno que usa tu build de desarrollo (las variables `EXPO_PUBLIC_`, la dirección del backend y el token de Lynkeus), porque esos valores quedan dentro del paquete. Si armas el paquete tú, ponle delante también las variables de `build.env`; los que arma Lynkeus ya las llevan.

Si varias corridas arrancan a la vez (por ejemplo, varios agentes con su propio `case run`) y el paquete hay que rehacerlo, solo una lo arma. Dos empaquetadores en la misma carpeta chocan en la caché de Metro que vive ahí (`ENOTEMPTY … .metro-tmp`), y además cada uno tarda minutos en hacer lo mismo. La primera corrida deja un candado junto a la carpeta (`.lynkeus/fastsim-ios.bundling`) mientras revisa y empaqueta; las demás avisan que otra corrida está empaquetando, la esperan y usan ese paquete. Si el candado quedó de una corrida que murió, la siguiente lo toma.

Corre los casos como siempre:

```bash
npx lynkeus case run --on fastsim:ios <casos>
npx lynkeus case run --on fastsim:android --jobs 4 <casos>
```

Con `--jobs <n>` corren `n` casos a la vez. Cada caso empieza de cero, sin el almacenamiento ni la navegación del anterior. Si cambió un archivo del que sale el paquete, `case run` vuelve a empaquetar antes de empezar, así que nunca se prueba código viejo. Tocar algo que el paquete no lee, como `jest.config.js` o un caso, no dispara otro empaquetado. `--seed`, `--locale`, `--time-zone` y `--epoch` también llegan a FastSim (mira los [datos de arranque](/es/reference/cli/#datos-de-arranque)). Si un caso tiene [reloj propio](/es/reference/case-format/#el-reloj-de-un-caso) (`launch: { time: "12:00" }`), su host arranca a esa hora.

La app guarda la dirección de su backend en el momento de empaquetarse, así que conviene ponerla en `lynkeus.config.json` y no depender de lo que tenga exportado la terminal. Cuando Lynkeus empaqueta la app para FastSim le pasa `build.env`, las mismas variables que `setup` usa para compilar en el dispositivo y para Metro, y esas pisan las de la terminal. Si ninguna de las dos define la variable de `apiEnv`, usa `apiUrl`. El host headless recibe lo mismo. Así un caso con sesión iniciada habla con la base de datos donde escriben sus fixtures, sea cual sea el target:

```json
"build": { "env": { "API_URL": "http://localhost:3006/api/mobile" } }
```

Si el paquete se hizo con otros valores, `case run` y `fastsim start` lo rehacen antes de arrancar. Para saberlo, Lynkeus mira el `build-env.json` que deja junto a cada paquete que arma. Si el paquete lo armaste tú, busca dentro la dirección que dan `build.env` o `apiUrl`.

El paquete es de release, así que `__DEV__` vale `false`. Si registras comandos de la app (`reset`, un atajo para iniciar sesión) dentro de `if (__DEV__)`, en FastSim no existen: llama a `qa.register` fuera de esa condición. En producción no tiene efecto (mira la [API del agente](/es/reference/agent-api/#qa)).

Lo mismo vale para pantallas u hojas que la app solo muestra en un build de desarrollo, como una hoja de inicio de sesión de prueba que reemplaza el login real con Google o Apple. Headless corre la app con `__DEV__` en `true`: un caso que llega a esa hoja pasa ahí, y en FastSim espera un control que nunca aparece, porque la app sigue el camino de release (el SDK de inicio de sesión real). Si un paso falla en FastSim esperando un testID que nunca estuvo en pantalla, y el código de la app dibuja ese testID detrás de un `__DEV__` (en su propio archivo, o en uno que lo importa, de forma directa o a través de una función propia), los motivos del fallo nombran el archivo y la línea. Para un caso así, limítalo a headless con `targets: [headless]`, o haz que la app muestre la hoja según una opción o una variable de entorno en vez de `__DEV__`.

Con una condición como `(__DEV__ || process.env.TEST_BUILD === '1')`, los builds de la tienda siguen sin la hoja y FastSim puede mostrarla: el empaquetador escribe las variables de entorno dentro del bundle, así que basta con declararla en `build.env` de `lynkeus.config.json` (`"build": { "env": { "TEST_BUILD": "1" } }`). Si la condición acepta una variable así, los motivos del fallo lo dicen y traen esa línea lista, y la próxima corrida vuelve a empaquetar la app con ella.

## Desde un agente de IA

El [servidor MCP](/es/guides/ai-agents/) ofrece lo mismo como herramientas: `fastsim_install` para instalarlo, `case_run` para correr casos y `fastsim_start` y `fastsim_stop` para recorrer la app en FastSim antes de escribir un caso. Si `fastsim_start` recibe una carpeta vacía, o no hay paquete para esa plataforma, primero lo crea. Cada respuesta empieza diciendo dónde corre la app, por ejemplo `[FastSim iOS]` o `[iOS Simulator]`.

`fastsim_start` arranca la app con los mismos valores de `launch` que usa `case run`: idioma, zona horaria, semilla y reloj de `lynkeus.config.json`. Así, mientras recorres la app, ves los mismos textos que comprueban los casos. La respuesta dice qué valores aplicó. Si el FastSim instalado no puede cambiar el idioma de la app, lo avisa con una línea `⚠`, y la app queda en el idioma del host.

En FastSim el teclado queda abierto después de escribir, igual que en un teléfono, y tapa lo que está debajo del campo. Si un paso falla con `the software keyboard is up`, pon antes `app.call: { command: dismissKeyboard }` o toca algo fuera del campo.

El servidor nunca abre un navegador. Si no hay una sesión guardada ni una key, el agente te pide que ejecutes `lynkeus login` en una terminal.

## Límites

- Una app con módulos nativos propios puede necesitar valores de prueba para ellos en `cases.nativeMocks` (mira la [configuración](/es/reference/configuration/)).
- Mapas, web views y vistas previas de la cámara ocupan su lugar en la pantalla, pero no muestran contenido.
- Las hojas del sistema (`Share.share` de React Native, una hoja de acciones de iOS) no se dibujan, y la app nunca se entera de que se compartió algo o de que se cerró. Cuando un toque abre una, la corrida lo avisa, y si el paso siguiente falla, su error nombra la hoja; con una biblioteca para compartir como react-native-share, nombra la llamada nativa que hizo la app. Lo que pasa después de la hoja se revisa en un dispositivo, o esos pasos van bajo `on: device`.
- Los `app.mock` con los que empieza un caso ya están activos cuando la app hace su primera petición, aunque la haga mientras carga y antes de que se conecte el agente: Lynkeus se los entrega al host al arrancarlo. Un mock que viene después de otro paso se activa cuando llega su paso.
- El selector de react-native-image-picker no se dibuja. Cada vez que la app lo abre recibe lo que el caso preparó con `app.gallery` (un archivo, o `cancel: true`); si no preparó nada, cuenta como cancelado.
- Si la app se reinicia con `DevSettings.reload()`, con `react-native-restart` o con `reloadAsync()` de `expo-updates`, FastSim la vuelve a arrancar en el mismo host sin borrar lo guardado. Si usa un módulo nativo propio para reiniciarse, la llamada se pierde hasta que la declares en `cases.nativeMocks` con `"AppRestart.restart": { "restart": true }` (mira [apps que se reinician solas](/es/reference/configuration/#apps-que-se-reinician-solas)).
- FastSim no sale de esta máquina, salvo hacia los servidores que pongas en [`network.allow`](/es/reference/configuration/#servidores-permitidos-network), pensado para un backend de pruebas remoto. Un SDK de autenticación, la analítica o una imagen remota se quedan sin respuesta. Cuando un caso falla, esas llamadas aparecen juntas en una línea con sus dominios, aparte de las peticiones de la app.
- Los WebSockets que la app abre hacia esta máquina (Action Cable, Socket.IO, suscripciones de GraphQL) se conectan a su servidor igual que en un dispositivo. `app.mock` con `socket` puede retener, descartar o cambiar los mensajes que llegan, pero no inventarlos. Por eso las actualizaciones en tiempo real llegan únicamente si el backend las manda: una pantalla que espera un aviso (un pago que confirma el proveedor, una cuenta que se activa sola) se queda esperando si el backend local corre sin su servidor de tiempo real o si el sandbox del proveedor nunca manda el evento. Hay tres salidas: que el backend lo mande, con un fixture que lleve el registro al estado que el evento anuncia (casi todos los backends lo transmiten al cambiar); simular con `app.mock` la petición HTTP que la pantalla hace cuando llega el evento; o simular la que consulta periódicamente como respaldo, con `patch`. Un servicio de tiempo real de terceros, como cualquier otra llamada fuera de la máquina, no responde.
- Un resultado en iOS no dice nada de Android: prueba cada plataforma por separado.

## Problemas frecuentes

**`A step only the person can do: run lynkeus login in a terminal …`** (código de salida 2). No hay sesión guardada ni key, o la sesión venció. En una terminal, ejecuta `lynkeus login`. En el CI, define `LYNKEUS_CLOUD_KEY`.

**El servicio rechaza la key, la sesión o la organización.** La organización a la que llegaste no tiene FastSim habilitado, o la key no tiene permiso para usarlo. El mensaje dice qué organización fue y con qué credencial entraste; revisa eso primero:

- Una sesión de `lynkeus login` vale para una sola organización: la que elegiste en el navegador. Si perteneces a varias, el mensaje nombra las que sí tienen FastSim. Vuelve a ejecutar `lynkeus login` y elige una de ellas.
- `LYNKEUS_CLOUD_KEY` tiene prioridad sobre la sesión, y en lynkeus.io también `LYNKEUS_REPORTS_KEY`. Pasa seguido que una key de reportes de otra organización, definida en `mise.local.toml` o en la shell, te deje en la organización equivocada; el mensaje lo avisa. Ejecuta el comando sin esa variable (`env -u LYNKEUS_REPORTS_KEY lynkeus fastsim install …`) o define `LYNKEUS_CLOUD_KEY` con una key de la organización correcta, creada con "May download Lynkeus FastSim".

Si ninguna de tus organizaciones tiene FastSim, escribe a [admin@lynkeus.io](mailto:admin@lynkeus.io).

**`Lynkeus FastSim for android not installed in <carpeta>`, aunque lo instalaste.** La terminal y el servidor MCP arrancaron con valores distintos de `XDG_CACHE_HOME` o `LYNKEUS_FASTSIM_DIR` y miran carpetas distintas. El mensaje dice qué carpeta leyó: arranca los dos con los mismos valores.

**`… its app's agent stayed off, as the bundle carries no Lynkeus token`.** La app se empaquetó sin el token del proyecto. Vuelve a empaquetarla con `EXPO_PUBLIC_LYNKEUS_TOKEN` definido, o deja que lo haga `case run`.

**`the FastSim bundle at … does not carry API_URL=…` o `… was made with another environment than lynkeus.config.json gives now`.** El paquete apunta a otro backend que el de la configuración: la app consultaría una base de datos en la que los fixtures nunca escribieron. Lynkeus lo vuelve a empaquetar con `build.env`. Si después aparece `⚠ it still does not carry …`, la app no lee esa variable al empaquetarse (la toma del código nativo, por ejemplo) y en FastSim usa la dirección que tenga por defecto.

**`the FastSim bundle at … is older than …`.** El código cambió y Lynkeus no pudo volver a empaquetar la app. Ejecuta el comando que muestra el mensaje, corrige lo que diga y corre los casos de nuevo.

**`Unknown method <nombre> (this is a release bundle, __DEV__ is false, …)`.** Ese comando se registra dentro de `if (__DEV__)`. Saca `qa.register` de la condición.

**`[FastSim: X.getConstants() answered nothing …]` … `"main" has not been registered`.** Al arrancar, la app pidió una constante del módulo nativo `X` y no había un valor para darle. El mensaje dice de qué paquete es `X` y qué constantes declara. Dale un valor a cada una en `cases.nativeMocks`, por ejemplo `"MyModule.apiBaseUrl": { "value": "https://example.com" }`, y corre de nuevo. Ojo con los kits de FastSim hasta el 2026.12.06: daban ese valor si la app leía `MyModule.apiBaseUrl`, pero `MyModule.getConstants()` seguía volviendo vacío, y en los módulos que FastSim ya simula ganaban sus propias constantes (un número de versión, por ejemplo). Si tu app desestructura `getConstants()` al importarse, instala un kit más nuevo con `lynkeus fastsim install --platform <ios|android>`.

**`⚠ the host answered nothing for CameraDevices.getConstants(), … (said only in its log)`.** FastSim deja estas pistas solo en su propio log (`hosts/<puerto>.err`, en la carpeta del bundle). La app muchas veces usa esa respuesta vacía bastante después, y el error que aparece no menciona nada nativo: por ejemplo, `Cannot read property 'filter' of undefined`. Por eso `case run` lee el log del host de cada caso y muestra todas esas llamadas en su respuesta, con lo que hay que poner en `cases.nativeMocks`, los casos donde aparecieron y, si son constantes, las claves que declara el paquete del módulo. Un caso que falló y `why` muestran las de ese caso. Responde cada una con lo que daría un dispositivo; por ejemplo, para un simulador sin cámaras: `"CameraDevices.availableCameraDevices": { "value": [] }`.

**`[FastSim: X.load() answered nothing …]`, o `Object is not a function` después de darle un valor a `X.load`.** `load` es un método: no lleva un valor sino lo que devuelve, como `"X.load": { "result": { "ready": true }, "sync": true }`. Quita `sync` si en el dispositivo el método devuelve una Promise. Con `value`, el método pasa a ser ese valor y la llamada de la app falla. Desde el kit 2026.12.06, FastSim tiene esa respuesta antes de que corra el primer módulo del bundle, así que también la recibe un `getConfig()` que se llama al importar.

**`a native value the host does not know reaches what the app sends`, seguido de `X-BundleVersion: undefined (in a request to …)`.** En los kits posteriores al 2026.12.06, FastSim lee como `undefined` una constante en mayúsculas que ningún módulo simulado conoce (por ejemplo `RNDeviceInfo.BUNDLE_VERSION`) y anota en su log cada petición que lleva `undefined` o `[native code]` en un encabezado. `case run` muestra esos encabezados al terminar, debajo del caso que falló y en `why`, junto con la entrada de `nativeMocks` que le da un valor. Si el backend revisa ese encabezado (por ejemplo, para exigir una versión mínima de la app), rechaza la petición y el caso falla lejos de la causa. Dale a la constante el valor que tendría en un teléfono.

**Una espera o una comprobación que se rindió mucho antes de su `timeoutMs`.** En FastSim el reloj de la app se adelanta mientras anima o duerme. Hasta la 0.7.7 el agente medía `timeoutMs` con ese reloj, así que una espera de 15 s podía terminar a los pocos cientos de milisegundos. Ahora las esperas se miden con el reloj real: si el plazo del agente vence antes de tiempo, Lynkeus le vuelve a pedir que espere lo que falta.

**`nativeMocks not in place when the app read them on Lynkeus FastSim`.** Esas constantes están en `cases.nativeMocks`, pero FastSim no las tenía cuando la app las leyó. Lynkeus se las pasa a cada host de FastSim en sus variables de entorno al arrancarlo, sea con `case run`, `ci` o `fastsim start`, antes de que corra el primer módulo. Un host que arrancaste por tu cuenta no las recibe, y un kit viejo puede no aplicarlas todas. Corre los casos con Lynkeus y con el último kit (`lynkeus fastsim install --platform <ios|android>`).

**`status` muestra FastSim como `installed, not yet seen running this app`.** Que FastSim esté instalado no garantiza que tu app arranque ahí. Corre un caso con `case run --on fastsim:ios <caso>`; si la app no arranca, `status` muestra el error que dejó.
