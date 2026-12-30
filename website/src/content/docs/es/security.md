---
title: Seguridad
description: Qué expone el agente y a quién, por qué solo existe en builds de depuración, cómo funciona el token y qué guarda el servicio de reportes.
---

Lynkeus pone dentro de tu app un componente que acepta órdenes de afuera: leer la pantalla, pulsar, escribir, navegar. Antes de adoptarlo es razonable preguntar quién puede dar esas órdenes, qué puede ver, y si algo de eso llega a los usuarios. Esta página responde esas preguntas.

Está escrita para quien decide si lo adopta y para quien lo instala. Tiene tres partes: el agente dentro de la app, el host sin pantalla, y el servicio de reportes, que es la única parte de Lynkeus que saca datos de tu máquina.

## El resumen

- El agente solo existe en builds de depuración. En iOS, el código nativo que sintetiza toques no se compila en un build de producción. En Android, se niega a correr si la app no es depurable.
- Dentro de la app no escucha nada. La app se conecta hacia afuera, a tu propia máquina.
- Con un token, el agente solo atiende al driver que conoce el secreto. Un token que la app pasa y llega vacío deja al agente apagado: nunca termina atendiendo a cualquiera.
- El CLI, el agente y el host sin pantalla no envían nada a ningún servicio. Lo único que sale de tu máquina es lo que subes con `--push` o con `lynkeus report push`, y eso lo decides en cada ejecución.

## El agente dentro de la app

### Qué puede hacer quien lo maneja

Quien esté conectado al agente como driver puede hacer, en esencia, lo mismo que una persona con el teléfono en la mano, y además leer algunas cosas que una persona no ve.

| Capacidad | Detalle |
|---|---|
| Leer la pantalla | Todos los textos, etiquetas, `testID` y valores de los campos que la app tiene montados, y la ruta actual con sus parámetros. |
| Actuar | Pulsar, escribir, arrastrar, navegar a cualquier ruta y abrir un enlace profundo. |
| Ver las peticiones | El método, la URL, el estado y la duración de cada petición HTTP de la app. Sus cabeceras y cuerpos, solo mientras el driver los pide (lo hace `case run` cuando guarda evidencia con `--out`). |
| Ver la traza | Las rutas visitadas, los cambios en los stores observados, los eventos de analítica y los comandos ejecutados. |
| Ejecutar los comandos de la app | Todo lo que tu app registró con `qa.register`, además de leer el estado de los stores que mostró con `qa.observe`. |

Los dos últimos puntos dependen de ti. El agente no expone ningún store ni ningún comando que tu app no le haya entregado de forma explícita.

### Qué queda fuera, siempre

El agente recorta algunos datos antes de que salgan de la app:

- **Los campos de contraseña.** El valor de un campo con `secureTextEntry` llega enmascarado con `•`.
- **Las cabeceras y los cuerpos de las peticiones, salvo cuando el driver los pide.** Por defecto, de una petición solo quedan el método, la URL, el estado y la duración, que es lo que ven `lynkeus requests` y `lynkeus trace`. Cuando un driver activa `networkBodies` (lo hace `case run` si la ejecución guarda evidencia con `--out`, para que el reporte muestre qué se envió y qué se recibió), el agente guarda también las cabeceras y los cuerpos de las peticiones que siguen. Antes de guardarlos reemplaza por `…` el valor de las claves con nombre de secreto (contraseñas, códigos, PIN, tokens, números de tarjeta, `Authorization`, cookies, claves de API) y corta cada cuerpo a 16 000 caracteres. Un secreto bajo una clave que no lo parece, o dentro de un texto libre, no se oculta.
- **Los valores sensibles de la URL.** Se oculta el valor de todo parámetro de la consulta con nombre de secreto (`token`, `accessToken`, `api_key`, `password`, `otp`) y también lo que sigue a una palabra de la ruta como `token` o `session`. El nombre se lee por palabras, así que `monkey` o `statusCode` no cuentan; la regla completa está en el [protocolo](/es/reference/protocol/).
- **El contenido de los stores en la traza.** Cuando un store observado cambia, la traza anota qué claves de primer nivel cambiaron, con sus valores en forma corta. Un objeto o una lista se reduce a su tamaño. Un texto de más de 80 caracteres se corta. Y el valor de una clave con nombre de secreto se reemplaza por `…`, con esa misma regla. La traza es parte de lo que un reporte sube, y por eso no lleva secretos ni cargas completas.

Hay tres límites que conviene conocer. En la ruta de una URL solo se oculta lo que sigue a una palabra conocida: en `/reset/<token>` el secreto queda visible. En la traza de un store, el recorte se guía por el nombre de la clave: un texto corto o un número bajo una clave que no parece un secreto se anota tal cual. Y el comando `stores` no acorta los valores: `lynkeus call stores` le devuelve a quien maneja la app el estado completo, donde solo se ocultan los que tienen nombre o aspecto de secreto. No observes con `qa.observe` un store que guarda una credencial bajo un nombre que no lo dice.

:::note[Desde 0.3.0]
El recorte de los textos largos y de las claves con nombre de secreto en la traza llega con la versión 0.3.0.
:::

### A quién se lo expone

El agente no abre ningún puerto. **Es la app la que se conecta hacia afuera**, a una dirección fija: `localhost` en iOS, y `10.0.2.2` en el emulador de Android, que es la dirección de la máquina que aloja al emulador. Dentro de la app no escucha nada, y nada es alcanzable desde la red.

En la práctica, quien puede manejar la app es quien pueda escuchar en el puerto del driver (`8123` por defecto) en tu máquina. En una máquina de desarrollo, eso es cualquier proceso local. Para eso está el token.

### El token

El token es un secreto compartido entre la app y su driver. Cuando montas el agente con un token, la app exige que el driver se lo presente en su primer mensaje. Hasta entonces no se presenta ni atiende ninguna orden: cada petición recibe el error `unauthenticated`.

```js title="index.js"
import { auto } from 'lynkeus-agent/auto';

auto({ token: process.env.LYNKEUS_TOKEN });
```

El CLI lee el mismo valor de la variable de entorno `LYNKEUS_TOKEN` o, si no está definida, del archivo `.lynkeus/token` que crea `lynkeus init`. Ese archivo queda fuera de git (`init` lo agrega al `.gitignore` de `.lynkeus`) y se escribe con permisos de lectura solo para quien lo creó.

A la app el valor hay que hacérselo llegar, porque React Native no le da ningún entorno. En una app de React Native lo escribe en el bundle el plugin de Babel `lynkeus-agent/babel`, que toma el valor del entorno de Metro. El plugin actúa solo en un bundle de desarrollo, con una excepción: el bundle que arma `fastsim-bundle` para Lynkeus FastSim, que es de release y se marca con `LYNKEUS_FASTSIM_BUNDLE=1` mientras se arma. El build que subes a la tienda no tiene esa variable, así que el token nunca llega a producción. En Expo, la app lo lee de `EXPO_PUBLIC_LYNKEUS_TOKEN`.

**Un token vacío no abre la puerta.** Si la app pasa un token y el valor llega vacío, porque falta el plugin o porque Metro arrancó sin la variable, el agente queda apagado y la app lo dice en su log. No se convierte en un agente sin token que atiende a cualquiera. Con una app que monta el agente sin `token` pasa igual. Atender sin token solo ocurre con la opción `allowUnauthenticated: true`, pensada para un entorno de pruebas aislado, al que ningún otro proceso llega.

:::note[Desde 0.3.0]
Hasta la versión 0.6.x una app sin `token` atendía a cualquiera; desde la 0.7.0 queda apagada. Antes de la versión 0.3.0, un token vacío significaba "sin token". Como `process.env.LYNKEUS_TOKEN` vale `undefined` dentro de un bundle, una app de React Native que montaba el agente con esa expresión atendía a cualquier driver que se conectara. Si actualizas desde una versión anterior, agrega el plugin (`npx lynkeus init` lo hace) y arranca Metro con la variable definida.
:::

Tres recomendaciones:

- **Úsalo siempre.** Sin token, el agente queda apagado. Con `allowUnauthenticated`, cualquier proceso de tu máquina que escuche en ese puerto maneja tu build de depuración.
- **Que sea por máquina y no esté en el repositorio.** El token protege contra otros procesos de la misma máquina. Un valor fijo que todos conocen protege menos.
- **Tenlo por lo que es.** El valor queda dentro del bundle de desarrollo. Protege una app en desarrollo contra procesos locales; no es una credencial para proteger datos de producción.

El token viaja sin cifrar por una conexión WebSocket local (`ws://`). Eso es adecuado para una conexión dentro de la misma máquina, que es para lo que está pensado.

### Por qué solo en builds de depuración

Un componente que acepta órdenes de afuera no debe existir en la app que reciben tus usuarios. Lynkeus lo impide en varias capas, y ninguna depende de que te acuerdes de apagar algo.

| Capa | Qué garantiza |
|---|---|
| `enabled` vale `enabledByDefault()` por defecto | Es verdadero solo en desarrollo (`__DEV__`) y en un host de Lynkeus FastSim, que marca su entorno con una variable global antes de que corra el código de la app; esa variable no existe en ningún otro lugar. Un bundle de tienda no tiene ninguna de las dos cosas, así que el agente no arranca. |
| El cliente se carga solo cuando hace falta | El cliente es todo lo que lee la pantalla y habla con el driver. Solo se evalúa si `enabled` es verdadero, sea cual sea la forma en que la app importa el paquete y lo que Metro esté configurado para incorporar. Un bundle de producción lleva el paquete, y ese código nunca se ejecuta ahí. |
| El token no viaja a producción | El plugin `lynkeus-agent/babel` escribe el token solo en un bundle de desarrollo o en uno armado por `fastsim-bundle`. |
| iOS: `#if DEBUG` | La síntesis de toques usa una API privada de UIKit, la misma técnica en la que se apoyan KIF y Detox. Está envuelta en `#if DEBUG`: en un binario de producción esos símbolos no existen. No están desactivados; no están. |
| Android: `FLAG_DEBUGGABLE` | El módulo nativo se niega a correr si la app no es depurable. |

### El caso que las capas no cubren

Queda un caso que solo tú puedes cerrar: **un build de depuración que apunta a tu backend de producción**.

Ese build pasa todas las comprobaciones anteriores, porque es de depuración. Pero ahí el agente maneja una app con sesión en cuentas reales, sobre datos reales. Un `lynkeus crawl` en ese build pulsaría botones que hacen cosas de verdad.

Ciérralo condicionando `enabled` a tu entorno, partiendo del valor por defecto (`enabledByDefault` se importa de `lynkeus-agent`):

```js
auto({
  token: process.env.LYNKEUS_TOKEN,
  enabled: enabledByDefault() && config.ENV !== 'prod',
});
```

:::danger
Un build de depuración que habla con un backend real, con cuentas reales, no debe correr el agente. El valor por defecto no distingue ese caso; tu configuración de entorno sí.

La condición solo puede restringir. Una que sea verdadera donde el valor por defecto es falso, como `config.ENV !== 'prod'` a secas, enciende el agente en un bundle de release para cualquier entorno que no sea producción, por ejemplo un build de staging que repartes a testers. Tampoco partas de `__DEV__` solo: FastSim corre un bundle de release donde vale `false`, y el agente quedaría apagado ahí. `lynkeus init` escribe `auto({ token })` sin `enabled`, así que el valor por defecto rige sin que hagas nada.
:::

## El host sin pantalla

El host sin pantalla (headless) ejecuta tu app en Node, sin simulador. La capa nativa está simulada, pero el JavaScript de la app corre de verdad y habla con un backend de verdad. Por eso tiene tres protecciones propias.

**El token es obligatorio.** `lynkeus headless start` se niega a arrancar sin el token del proyecto (`.lynkeus/token` o `LYNKEUS_TOKEN`). El mensaje explica el motivo: `a hosted app talks to a real backend, and without one any local process could drive it`.

**La red está limitada a tu máquina.** Con `network: 'real'`, el host rechaza cualquier petición a un servidor que no esté en `networkHosts`, y esa lista por defecto solo contiene la propia máquina (`127.0.0.1` y `localhost`). Una herramienta automática apuntada a producción es exactamente el accidente que esto previene.

**La dirección de la API queda dentro de esa barrera.** El archivo que genera `lynkeus headless init` no revisa la dirección de la API. Si la app lee una que no es local, sus peticiones se rechazan como las de cualquier otro host. Solo las peticiones que responde una regla de `lynkeus mock` se contestan siempre: no salen del proceso.

Si amplías `networkHosts`, hazlo sabiendo que es la barrera entre un test automático y un servidor que no es tuyo.

## Lo que queda en tu máquina

El CLI escribe sus archivos en la carpeta `.lynkeus/` de tu app: el mapa, las pantallas grabadas, las referencias de `snapshot` y las ejecuciones. Todo eso es producto de una ejecución; se puede borrar y volver a generar.

Algunos de esos archivos contienen lo que la app mostró: capturas de pantalla, textos de pantalla, URL de peticiones. Trátalos como tratarías los artefactos de cualquier suite de tests. Si tus tests corren contra datos que no deben circular, no subas `.lynkeus/` al repositorio.

Los comandos `crawl` y `smoke` merecen una mención aparte, porque actúan por su cuenta. `crawl` va con cuidado por defecto: en cuanto una pulsación hace que la app escriba (un `POST`, `PUT`, `PATCH` o `DELETE`), deja de explorar más allá y no vuelve a pulsar ese control. Pero esa primera pulsación sí ocurre y sí escribe. Si no puede cambiar nada, usa `--read-only`, que responde con un 403 a cada escritura sin dejarla salir de la app. Los controles que no deben tocarse nunca se declaran en `crawl.never`, en [`lynkeus.config.json`](/es/reference/configuration/). Lynkeus no trae ninguna lista propia.

## El servicio de reportes

El servicio de reportes, en [lynkeus.io](https://lynkeus.io), es un servicio aparte de Lynkeus: recibe una ejecución y la muestra como una página que tu equipo puede abrir. Es opcional. Sin él, Lynkeus funciona igual y nada sale de tu máquina.

### Qué se sube, y cuándo

Solo se sube algo cuando lo pides: con `--push` en `lynkeus case run`, o con `lynkeus report push <dir>`. Se sube el directorio que escribió `--out`, y nada más:

| Archivo | Qué contiene |
|---|---|
| `run.json` | Cuándo empezó y terminó la ejecución, la plataforma, los totales, y la rama y el commit de git desde los que se hizo. |
| `cases.jsonl` | Una línea por intento de cada caso: su id, título, descripción y archivo, y sus pasos. |
| capturas de pantalla | Una por paso de la app, si ejecutaste con `--screenshots`. |
| videos | Uno por caso, si ejecutaste con `--video`. |

El contenido de `cases.jsonl` es lo que más conviene mirar. Cada paso lleva el texto del paso tal como está escrito en el caso, su resultado, su error si falló, y además:

- Los eventos de analítica que la app envió durante el paso, con sus propiedades.
- Con `--traces`, lo que el backend hizo por ese paso: las peticiones, las consultas, los jobs y las llamadas salientes que exportó por OpenTelemetry, con sus atributos.
- Las peticiones que hizo la app durante el paso, con sus cabeceras y cuerpos (con los secretos recortados como se explicó arriba), y lo que la app imprimió: su consola, los errores sin atrapar y, en un simulador o un emulador, su log nativo.
- Si el caso falló, la evidencia: el listado de la pantalla en ese momento, las últimas peticiones y el diagnóstico.

Tres consecuencias prácticas:

- **Los valores escritos en un caso llegan al reporte.** El texto de un paso `app.type` incluye lo que se escribió. No pongas credenciales reales en un caso.
- **Los cuerpos de las peticiones y los logs de la app llegan al reporte.** El recorte de secretos se guía por el nombre de la clave. Un dato personal en un cuerpo, o algo que la app imprime en su consola, se sube tal cual.
- **Las capturas de pantalla muestran lo que la app mostró.** Si tus tests corren contra datos personales reales, esos datos aparecen en las imágenes.
- **Los atributos de las trazas vienen de tu backend.** Qué incluyen (el texto de una consulta SQL, por ejemplo) depende de cómo esté configurado tu SDK de OpenTelemetry.

La recomendación es la misma en los tres casos: ejecuta contra un backend de pruebas, con datos de prueba. En CI, levanta el backend que el job prueba, con datos sembrados para tests. No hace falta ningún entorno compartido ni interviene ningún dato de producción.

### Quién puede abrir un reporte

Un reporte se puede abrir de dos maneras: con su enlace, o como miembro de tu organización.

El enlace tiene la forma `https://lynkeus.io/r/<token>`. El token es propio de esa ejecución e imposible de adivinar, pero **quien tiene el enlace puede abrir el reporte sin iniciar sesión**, con sus capturas y sus videos. Es lo que permite pegarlo en un pull request. Trata el enlace como tratarías el contenido: no lo pegues donde no pegarías las capturas de pantalla.

Las personas entran al servicio con su cuenta de Google o de GitHub. Cada una tiene una organización propia, o se suma a la que la invitó.

### La clave de API

Para subir ejecuciones, el CLI se identifica con la clave de API de la organización, que lee de `LYNKEUS_REPORTS_KEY`.

- La clave se muestra una sola vez, cuando la creas. El servicio guarda únicamente su hash (SHA-256), así que no puede volver a mostrártela.
- Quien tiene la clave puede subir ejecuciones y leer las de la organización.
- Guárdala como un secreto. En CI va en los secretos del repositorio, nunca en el archivo del workflow.
- Una clave se puede borrar desde el servicio. Si una se filtra, bórrala y crea otra.

### Cuánto tiempo se guarda

Las ejecuciones se conservan durante el período que fija el plan de tu organización y después se eliminan, junto con sus capturas, videos y demás archivos. Qué conserva cada plan, y por cuánto tiempo, está en [lynkeus.io/pricing](https://lynkeus.io/pricing).

Si el plan no conserva un tipo de archivo, como los videos, el servicio lo rechaza al subirlo y nunca lo guarda; el CLI lo avisa con `not kept on this plan: …` y el resto de la ejecución se sube igual.

`lynkeus report plan` muestra el plan de tu organización.

### Clientes de IA

El servicio ofrece un punto de acceso MCP para que un cliente de IA (Claude, Claude Code, Cursor y otros) lea las ejecuciones de tu organización, sus casos y lo que hizo el backend.

- El cliente actúa con tu sesión: la primera vez, Lynkeus te pide que apruebes el acceso y que elijas qué organización puede leer.
- Solo puede leer. No puede subir, modificar ni borrar nada.
- Puedes desconectarlo cuando quieras, desde la sección de miembros.
- Cuando alguien deja una organización, el acceso de sus clientes de IA a esa organización termina también.

No lo confundas con `lynkeus mcp`, el comando del CLI. Ese corre en tu máquina, maneja tu app y no habla con el servicio. Está descrito en [Agentes de IA](/es/guides/ai-agents/).

## Lista de comprobación

Antes de dejar Lynkeus instalado en un proyecto, repasa esto:

1. El agente se monta con un `token`, el valor no está en el repositorio y llega a la app: el plugin `lynkeus-agent/babel` está en `babel.config.js`, o la variable es `EXPO_PUBLIC_LYNKEUS_TOKEN` en Expo.
2. `enabled` queda en su valor por defecto, o es `enabledByDefault() && <tu comprobación de entorno>`; nunca una condición que pueda ser verdadera donde el valor por defecto es falso.
3. Ningún store que guarde credenciales bajo una clave que no lo parece pasa por `qa.observe`: tanto la traza como el comando `stores` las reconocen por el nombre.
4. Los comandos registrados con `qa.register` no hacen nada que no quieras que un proceso local pueda disparar.
5. Los tests corren contra un backend de pruebas, con datos de prueba.
6. `crawl.never` nombra los controles irreversibles de tu app.
7. `LYNKEUS_REPORTS_KEY` vive en los secretos de CI.
8. El equipo sabe que el enlace de un reporte se abre sin iniciar sesión.
