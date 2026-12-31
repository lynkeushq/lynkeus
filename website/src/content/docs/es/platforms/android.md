---
title: Android
description: Lo que es propio de Android al usar Lynkeus, con sus requisitos, la conexión desde el emulador, los comandos del sistema disponibles y los problemas conocidos.
---

Esta página reúne lo que es específico de Android: qué exige el agente para funcionar, cómo llega la app del emulador hasta el CLI, qué comandos del sistema existen y cuáles no, y qué suele fallar.

Supone que ya instalaste Lynkeus. Si no, empieza por [Instalación en React Native](/es/getting-started/installation-react-native/) o [Instalación en Expo](/es/getting-started/installation-expo/).

## Requisitos

- **Una app depurable.** El módulo nativo comprueba la marca `FLAG_DEBUGGABLE` de la aplicación y se niega a funcionar si no está. Un build de depuración la tiene; uno de producción, no.
- **React Native 0.76 o posterior, con la Nueva Arquitectura.**
- **Un emulador encendido**, con la app abierta.
- **`adb` disponible en la terminal.** El CLI lo usa para encontrar el dispositivo y para todo lo que ocurre fuera de la app, como tomar una captura de pantalla.
- **Node 22 o posterior** para el CLI.

El agente trae código nativo. Después de instalar o actualizar `lynkeus-agent`, recompila la app una vez.

## Cómo se conecta la app

Desde dentro del emulador, `localhost` es el propio emulador, no tu máquina. Por eso en Android el agente se conecta por defecto a `10.0.2.2:8123`: es la dirección con la que el emulador alcanza a la computadora que lo aloja. Si no se le da `host`, el agente prueba además `localhost` cuando `10.0.2.2` no responde, que es lo que alcanza el puerto de un teléfono por USB.

No tienes que configurar nada. El agente elige la dirección según la plataforma.

Si necesitas otro puerto, define `LYNKEUS_PORT` con el mismo valor para la app y para el CLI. Si necesitas otra dirección, las opciones `host` y `port` de `auto()` y de `<Lynkeus>` la cambian:

```js title="index.js"
import { auto } from 'lynkeus-agent/auto';

// Solo si el CLI no está en la dirección por defecto.
auto({ token: process.env.LYNKEUS_TOKEN, host: '10.0.2.2', port: 8123 });
```

## Un teléfono por USB

Un teléfono Android conectado por USB (o por la red de `adb`) funciona como un emulador en cuanto le dices a Lynkeus cuál es. Desde el teléfono, `10.0.2.2` no llega a tu máquina, así que el CLI hace dos cosas:

- Al empezar a escuchar, y cada vez que corres `lynkeus status`, ejecuta `adb reverse tcp:<puerto> tcp:<puerto>` en el dispositivo que nombraste o, si no nombraste ninguno, en cada emulador que lista `adb devices`. Eso le da el puerto del driver en su propio `localhost`, que también sirve a un emulador donde `10.0.2.2` está bloqueado. Lynkeus no toca un teléfono que nadie le pidió usar: para trabajar en uno, pon su número de serie en `device` dentro de `lynkeus.config.json`, en `LYNKEUS_DEVICE` o en `--device`. Sin `adb` o sin dispositivos, no hace nada.
- Una app Android que no recibió la opción `host` prueba primero `10.0.2.2` y después `localhost`, hasta que una responde. Con `host` explícito, usa ese.

El registro nativo del teléfono (`logcat`) se guarda en la evidencia de un caso igual que el de un emulador. Hace falta un build de depuración, como siempre. Un iPhone físico, en cambio, no está soportado: `simctl` solo maneja simuladores.

## Cómo se elige el dispositivo

Leer la pantalla, tocar y esperar no requieren elegir nada: esos pedidos viajan por la conexión que abrió la app. El dispositivo importa para lo que el CLI hace desde afuera, con `adb`, como `lynkeus screenshot`.

Al conectarse, la app dice en qué plataforma corre y cuál es su identificador. Cuando dice Android, el CLI busca su dispositivo con `adb devices`. Si hay más de uno listo, usa aquel donde la app tiene un proceso (`adb shell pidof`): las capturas y el video de un caso salen de ahí, nunca de un simulador de iOS encendido al lado. Si la app conectada cambia, vuelve a buscar. Cuando varios corren la app, o no puede saberlo:

1. Si `--device` o la variable `LYNKEUS_DEVICE` nombran un número de serie que `adb devices` lista como listo, usa ese.
2. Si no, usa el primero que esté listo.

```bash
adb devices
```

```
List of devices attached
emulator-5554	device
```

```bash
npx lynkeus screenshot inicio.png --device emulator-5554
```

El valor tiene que ser el número de serie exacto. Un nombre que no coincide con ninguno no produce un error: se usa el primer dispositivo. Es deliberado, para que un `device` pensado para el simulador de iOS no rompa las ejecuciones en Android cuando trabajas con las dos plataformas.

Si `adb devices` no lista ninguno, el mensaje es:

```
No Android device or emulator is up (adb devices lists none).
```

## Cómo se generan los toques

En Android el agente construye eventos `MotionEvent` y los entrega a la ventana de la actividad. Las teclas pasan por el `EditText` que tiene el foco.

No usa instrumentación ni pide el permiso `INJECT_EVENTS`. Los eventos entran por el mismo camino que los de un dedo, de modo que los reconocedores de gestos, los `Pressable` y las hojas los reciben como reales.

## Por qué solo en builds depurables

El agente permite manejar la app desde otro proceso. En una app publicada eso sería una puerta abierta, así que la comprobación está en el código nativo y no depende de una opción que alguien pueda olvidar.

Si la app no es depurable, las llamadas al módulo fallan con este mensaje:

```
Lynkeus is only available in debuggable builds
```

Del lado de JavaScript, además, el cliente del agente solo se carga cuando `enabled` es verdadero, y por defecto solo lo es en desarrollo y en Lynkeus FastSim, nunca en un build de tienda.

## Lo que el sistema le entrega a la app

Los comandos del grupo `os` actúan sobre el emulador desde afuera, a través de `adb`. En Android están estos:

| Comando | Qué hace |
|---|---|
| `lynkeus os permissions <grant\|revoke> <permiso>` | Concede o revoca un permiso. |
| `lynkeus os appearance <light\|dark>` | Cambia entre modo claro y oscuro. |
| `lynkeus os location <lat>,<lon>` | Fija la ubicación del emulador. |
| `lynkeus os appstate <background\|active>` | Manda la app al fondo (la tecla de inicio) y la trae de vuelta (su ícono del lanzador, la misma tarea). Con `active` espera a que el agente se conecte otra vez. `--app` nombra la app. |
| `lynkeus os language [etiqueta]` | Fija el idioma propio de la app y la reinicia. Desde Android 13 (API 33). |
| `lynkeus os deeplink <url>` | Abre una URL en la app, como se la entregaría el sistema. Lo resuelve el agente, no `adb`. |

Dos diferencias con iOS en los permisos. No existe `reset`: solo `grant` y `revoke`. Y el permiso se nombra como en Android. Puedes escribir el nombre completo o solo la última parte, que Lynkeus completa:

```bash
npx lynkeus os permissions grant camera --app com.example.myapp
npx lynkeus os permissions grant android.permission.ACCESS_FINE_LOCATION --app com.example.myapp
```

En el primer ejemplo, `camera` se convierte en `android.permission.CAMERA`.

`os language` usa `cmd locale set-app-locales`; en un Android anterior al 13 falla y lo dice. `os push` no está disponible en Android. Si lo ejecutas, el mensaje es:

```
"push" is not available on Android through lynkeus; permissions, appearance, location, language and appstate are
```

## Capturas de pantalla y píxeles

Un emulador tiene píxeles, igual que un simulador de iOS.

`lynkeus screenshot <archivo>` escribe en un PNG lo que se ve en ese momento. Está verificado en el emulador.

`lynkeus snapshot <nombre> --pixels` compara la pantalla con una imagen de referencia. Antes de tomarla, pone la barra de estado en modo de demostración (9:41, batería completa, sin notificaciones) para que el reloj no cuente como diferencia.

`lynkeus lint` mide además el contraste de cada texto contra lo que tiene detrás. Revisa los dos temas:

```bash
npx lynkeus os appearance light && npx lynkeus lint
npx lynkeus os appearance dark  && npx lynkeus lint
```

## Problemas conocidos

### Un toque cae por encima de su objetivo

Ocurría en apps que dibujan debajo de la barra de estado. La posición calculada para un elemento y la posición real de su vista diferían en la altura de esa barra, y el toque caía más arriba.

Está corregido a partir de la versión 0.2.0: el módulo nativo informa dónde está realmente cada vista. El arreglo vive en el código nativo, así que **hay que recompilar la app** después de actualizar `lynkeus-agent`. Hasta que lo hagas, el agente se comporta como antes.

### Todos los controles aparecen `~covered`

En un build de desarrollo, `lynkeus screen` marcaba cada control como `~covered`, y un caso agotaba su plazo antes de cada toque. La causa: React Native pone una capa invisible de depuración sobre todo build de desarrollo, y la búsqueda del agente tomaba por obstáculo cualquier vista visible sobre el punto.

Desde la versión 0.3.0, un control cuenta como cubierto solo por aquello en lo que un toque se detendría: el agente le pregunta a React Native cuál sería el destino del toque. El arreglo vive en el código nativo, así que **hay que recompilar la app** después de actualizar `lynkeus-agent`.

### Un campo se lee vacío después de escribir en él

`lynkeus screen` muestra `value=""` en un campo donde `type` acaba de escribir. Pasa en una app compilada antes de actualizar `lynkeus-agent`: el agente lee el valor de las propiedades de React, y un campo que la app no controla con una propiedad `value` no lo tiene ahí.

Desde la versión 0.3.0 el valor es lo que contiene el campo nativo. También aquí hay que recompilar la app después de actualizar; hasta entonces, el agente lee las propiedades como antes.

### El CLI no encuentra la app

La app intenta conectarse a `10.0.2.2:8123` apenas arranca. Si el CLI no la ve, revisa:

1. Que la app sea un build de depuración.
2. Que `enabled` sea verdadero en este entorno.
3. Que el log de la app no diga `lynkeus: the app passed a token and it is empty`. Si lo dice, el token no llegó a la app y el agente quedó apagado; el arreglo está en [Solución de problemas](/es/troubleshooting/).
4. Que el token que recibió la app sea el que lee el CLI (`LYNKEUS_TOKEN` o `.lynkeus/token`).

Si la app tarda en arrancar, `--attach-timeout <ms>` le da más tiempo.

### La app lleva otra versión del agente

Si actualizaste el CLI sin recompilar la app, Lynkeus avisa que las versiones difieren. Instala la misma versión de `lynkeus-agent` que la del CLI y recompila.

## Límites

- **Un teléfono por USB** funciona como un emulador (ver [Un teléfono por USB](#un-teléfono-por-usb)). Lo que el CLI hace desde afuera pasa por `adb` sobre el dispositivo.
- **Video.** `case run --out <dir> --video` filma el emulador o el teléfono con `adb shell screenrecord`, que graba 3 minutos como máximo por caso.
- **Notificaciones push.** No hay comando para entregarlas en Android. El idioma de la app se fija con `os language` solo desde Android 13.
- **Respuestas simuladas.** `lynkeus mock` y el paso `app.mock` funcionan en un emulador: contesta el agente dentro de la app (con `lost` incluido, y sin `--sticky`).
- **Builds de producción.** El agente no funciona en uno, y es intencional.

## Próximos pasos

- [Manejar la app](/es/guides/driving-the-app/)
- [Solución de problemas](/es/troubleshooting/)
- [Seguridad](/es/security/)
