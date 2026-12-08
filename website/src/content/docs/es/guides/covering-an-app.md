---
title: Cubrir toda la app
description: "Qué pedirle a tu cliente de IA para que cubra cada pantalla de la app con casos: el prompt, la lista de pantallas, los datos que cada una necesita, lo que de verdad bloquea y cómo no gastar de más."
---

Que una IA cubra una app entera no depende de una herramienta mágica de Lynkeus. Lynkeus le da los hechos: qué pantallas tiene la app, a cuáles ya llegan los casos, qué toques llevan a cada una y qué respuesta del backend esconde las que faltan. Decidir qué cubrir y armar los datos para que cada pantalla aparezca es razonamiento del modelo, y lo que más lo mejora es un buen prompt.

Esta guía junta lo que aprendimos dejando a un cliente de IA cubrir apps reales desde cero, sin nadie que contestara sus preguntas. Sirve para cualquier cliente con MCP: Claude Code, Codex, Cursor u otro.

## Antes de empezar

- Lynkeus conectado a la app y su servidor MCP agregado al cliente ([guía](/es/guides/ai-agents/)).
- Una forma de crear datos de prueba, idealmente un [servidor de fixtures](/es/guides/fixtures/) con comandos que crean usuarios y los dejan en un estado. Sin él la IA puede simular respuestas, pero los casos quedan más lejos del uso real.
- `cases.targets` definido, para que la IA sepa dónde tiene que pasar cada caso.

## El prompt

Copia esto en tu cliente y completa lo que está entre corchetes. Cada línea está porque, cuando faltó, la sesión terminó peor de una forma que pudimos medir.

```text
Cubre [nombre de la app] con casos de Lynkeus usando las herramientas MCP de lynkeus.

Contexto
- La app: [qué hace y para quién]. Áreas principales: [inicio de sesión,
  inicio, pagos, perfil, ajustes, notificaciones...].
- Datos de prueba: [servidor o comandos de fixtures; cómo entra un usuario
  de prueba].
- Backend: [URL local o de pruebas]. Nunca producción.
- Destinos: [cases.targets del proyecto]. Los casos van en [carpeta].
- Tests que ya existen: [ruta]. Léelos primero: son un piso, no la meta.
- Tiempo: [presupuesto]. No termines antes para ahorrar tiempo.

Meta
- Cada pantalla a la que puede llegar un usuario la recorre un caso que
  pasa. Antes de empezar, lee `guide coverage`.
- Solo cuentan las pantallas a las que se llega caminando: tocando,
  escribiendo, deslizando o volviendo atrás. app.nav sirve para empezar un
  recorrido, nunca para llegar a la pantalla que se prueba.
- Cada 15 minutos llama a case_coverage y anota la cifra de recorridas y
  la hora.

Reglas
1. Por cada pantalla sin cubrir: case_new; map_plan desde la pantalla
   recorrida más cercana; si no hay camino, crawl desde ahí. Lee el código
   de la app solo para saber qué muestra u oculta una pantalla.
2. Los datos nunca bloquean una pantalla. Si un dato la muestra o la
   oculta (un flag, una promoción, un saldo, un país, un estado), arma ese
   contexto en el caso: un fixture que pone o quita el estado, un app.mock
   de la respuesta u otro usuario o país. Di cuál en la descripción del
   caso. Si no hay fixture, simúlalo y anota qué comando falta.
3. Solo bloquean el hardware (cámara, sensores), las hojas nativas del
   sistema y las páginas web de terceros. Antes de dar una pantalla por
   bloqueada, escribe qué probaste y la respuesta exacta.
4. Toda comprobación tiene que poder fallar. Comprueba el resultado en
   pantalla y, si cambia algo, en el backend. Nunca debilites una
   comprobación; informa los bugs de la app con el error exacto y una
   segunda corrida que lo confirme.
5. Un caso que cambia algo que ven todos los casos lleva exclusive: true
   y lo deja como estaba en teardown.
6. Un caso está listo cuando pasa dos veces en los destinos.

[Opcional] Reparte la app por áreas entre subagentes con [un modelo más
barato], cada uno con un encargo corto: su área y su carpeta, estas reglas
y qué tiene que devolver. Vuelve a correr sus casos antes de contarlos.

Al terminar, informa la cifra de recorridas, una tabla con los casos, cada
pantalla que quedó con lo que probaste, y los bugs de la app.
```

Cambia las áreas, la línea de datos y el tiempo según tu app. La meta y las reglas déjalas: son lo que mueve la cifra.

## La lista de pantallas

La IA trabaja con `case_coverage` como lista de pendientes. Cruza el grafo de rutas de la app con los casos y sus últimas corridas aprobadas, y separa:

| Grupo | Qué es |
|---|---|
| Recorridas | Pantallas a las que un caso llega como lo haría una persona. Es la cifra principal. |
| Solo con salto | Pantallas a las que los casos solo llegan con `app.nav`. Prueba que se dibujan, no que alguien sepa llegar, y por eso se cuentan aparte. |
| Sin tocar | Las que ningún caso alcanza, ordenadas de la más barata a la más cara, con los toques que llevan a cada una. |
| Inalcanzables | Rutas muertas y pantallas que solo existen en desarrollo o en el menú de desarrollo. Quedan fuera de la cifra, con su motivo; [`cases.coverage`](/es/reference/configuration/#casescoverage) permite cambiar eso. |
| Detrás de un estado del backend | La petición que volvió vacía o con error, y los fixtures que parecen armar ese estado. |

Con eso, la IA repite un ciclo corto por pantalla:

1. Mira `case_coverage` y elige la pantalla sin tocar más barata.
2. Pide `case_new` con esa pantalla. El borrador trae el camino (los pasos de otro caso cuando ya llega), los fixtures posibles y las comprobaciones que faltan.
3. Si el borrador no sabe llegar, `map_plan` desde la pantalla recorrida más cercana. Si el mapa tampoco, `crawl` desde ahí. Un recorrido que empieza sin sesión solo ve las primeras pantallas: configura [`crawl.login`](/es/reference/configuration/#recorridos-automáticos) con la macro que inicia sesión.
4. Maneja la app solo para lo que el borrador no podía saber, escribe el caso y córrelo en los destinos.
5. Vuelve a `case_coverage`.

Anotar la cifra cada 15 minutos parece un detalle, pero cambia el resultado: la sesión que la anota sigue bajando por la lista, y la que no, suele parar cuando pasan los flujos principales.

## Una herramienta de datos de prueba es lo que cubre una app

Cuánto de una app puede cubrir una IA depende menos de la IA que de lo rápido que pueda dejar el backend en el estado que pide cada pantalla. En nuestras sesiones con una app grande, casi todas las pantallas que quedaron sin cubrir eran estados que la herramienta de datos del equipo todavía no sabía crear: un plan de membresía lleno, un retiro que pide control facial, una capacidad de pago habilitada para un solo país. Cada comando que se sumó a la herramienta convirtió esas pantallas en casos comunes.

Antes de pedirle a una IA que cubra la app, entonces, dale una herramienta que hable con el backend y arme cualquier estado en segundos. Hay dos formas que funcionan:

- **Comandos contra un backend local o de desarrollo**: scripts que usan el propio código del backend (sus modelos y servicios, no inserts a mano) para crear usuarios y fijar estados.
- **Un endpoint solo para pruebas en un backend de desarrollo o staging** que hace lo mismo por HTTP. Corre el mismo código que producción, se habilita por configuración solo fuera de producción y tiene credenciales propias.

Cualquiera de las dos se conecta a Lynkeus como [servidor de fixtures](/es/guides/fixtures/). Lo que la hace buena:

- **Un comando por cada estado que la app puede mostrar, y otro para quitarlo.** Una pantalla que se esconde mientras hay una promoción necesita la promoción apagada.
- **Los caminos reales del código.** Un estado escrito como lo escribirían las acciones de un usuario es lo que la app ve en producción; una fila insertada a mano muchas veces no.
- **Rápida**: unos segundos por comando, para que cada caso arme su propio contexto en cada corrida.
- **Respuestas que los casos reutilizan**: los ids que crea y lo que necesita un teardown para devolver el estado compartido.
- **Terceros resueltos en local**: pagos, verificación de identidad, payouts y sus webhooks con respuestas de sandbox que la herramienta puede aprobar o rechazar.
- **Se describe sola** (`lynkeus.describe`), así la IA encuentra el comando de un estado con una palabra.

Cuando a la herramienta le falta un estado, la IA simula la respuesta en ese caso y anota el comando que falta. Esa lista es la lista de tareas de la herramienta.

## Los datos no bloquean pantallas

La mayoría de las pantallas que una IA da por bloqueadas están escondidas por datos, no por algo imposible. El error que más vimos: una pantalla que solo aparece cuando no hay ninguna promoción activa, en un backend de pruebas con una promoción encendida para todos. La IA la informó como inalcanzable en vez de apagar la promoción en ese caso.

Si un dato muestra u oculta una pantalla, el caso arma el contexto. Hay tres caminos, en este orden:

1. **Un fixture que pone o quita el estado**, en el `setup` del caso. Quitar importa tanto como poner: una campaña, una tarea pendiente o un saldo lleno esconden pantallas igual que algo que falta. `fixtures_describe` con una palabra del estado encuentra el comando.
2. **Una respuesta simulada.** `app.mock` con `patch` cambia un campo de la respuesta real (una capacidad, un flag, una lista vacía) y deja pasar el resto. Una respuesta entera o un código de error llegan a las pantallas que solo se ven cuando algo falla. Detalles en [`app.mock`](/es/reference/case-format/#appmock-respuestas-simuladas-y-respuestas-perdidas).
3. **Otro usuario, país o idioma** cuyos datos ya muestran la pantalla.

```yaml
setup:
  - create_user: { as: u, country: "MX" }
  - end_campaigns: {}
steps:
  - app.mock: { route: "GET /api/profile", patch: { capabilities: ["instant_transfer"] } }
```

Tres costumbres para que estos casos no engañen:

- La `description` del caso dice qué contexto arma y por qué. En la evidencia, una petición simulada aparece como `(mocked)`: nadie la confunde con lo que respondió el backend.
- Si el servidor de fixtures no tiene comando para un estado, el caso lo simula y la IA anota qué comando falta. Esa lista le sirve a quien mantiene los datos de prueba.
- Un estado que ven todos los casos (un flag global, un banner para todos) va en un caso con `exclusive: true` que lo deja como estaba en `teardown`. Compartir estado es motivo para correr solo, no para saltarse la pantalla.

Un error del backend en el camino es un hallazgo: la IA lo informa con la petición y su respuesta, lo simula para seguir hasta las pantallas de detrás y lo deja escrito.

## Qué bloquea de verdad

Muy poco, y solo después de haber probado entrar:

- **Hardware**: cámara, lector de QR, sensor biométrico, NFC.
- **Hojas nativas del sistema** a las que la app cede el control: una billetera, el selector de fotos, la hoja de compartir, un inicio de sesión de la plataforma.
- **Páginas web de terceros**, o un WebView que el destino no puede mostrar.
- **Pantallas a las que nadie llega**, que Lynkeus ya deja fuera de la cifra.

No bloquean: los datos de prueba, un fixture que no existe, un flag, una promoción, un país o un estado (se arman); no conocer el camino (`map_plan` y luego `crawl`); una pantalla que solo abre una notificación o un enlace (`app.notification` o `app.deeplink`, y desde ahí se camina); un error del backend (se informa y se simula).

Pídele a la IA que cite lo que probó en cada pantalla que deja: la búsqueda de fixtures, la respuesta simulada, el plan y la respuesta exacta. Un motivo sin cita casi siempre es una pantalla a la que se podía llegar.

## Comprobaciones que comprueban algo

Un caso que pasa solo prueba algo si sus comprobaciones pueden fallar. En nuestras sesiones aparecieron comprobaciones que parecían estrictas y no miraban nada. Pide estas costumbres:

- **Rompe una vez cada tipo nuevo de comprobación**: cambia el texto o el valor esperado, corre el caso, mira que falle y déjalo como estaba.
- **Comprueba el resultado, no solo la pantalla**: el texto o el monto que produjo la acción y, si cambió algo, el backend con [`assert`](/es/guides/fixtures/#leer-el-backend-assert).
- **Espera lo que abre un toque.** Un toque sobre una pantalla que todavía carga puede no hacer nada; Lynkeus avisa cuando un toque no cambió nada, y la solución es esperar lo que carga la pantalla antes de tocar.
- **Cuidado con los carruseles y paginadores que pasan solos**: fueron la causa principal de casos intermitentes. Espera a que la app quede quieta, desliza con puntos `from` y `to` explícitos o toca el indicador de página, y espera un control propio de esa página.
- **Nunca debilites una comprobación para que pase.** Un bug de la app deja su caso fallando y se informa con el error exacto y otra corrida que lo confirme. Lo que falló una sola vez queda "sin verificar" hasta que se repite.

La guía de [tests intermitentes](/es/guides/flaky-tests/) explica qué te dice un reintento.

## Repartir el trabajo y gastar menos

Qué modelo usa tu cliente y cómo reparte el trabajo lo decides tú. Esto es lo que medimos:

- **El contexto es la factura.** El cliente vuelve a leer toda la conversación en cada llamada, así que en una sesión larga de cobertura las lecturas de caché fueron cerca del 80 % del costo. Mantén corto el contexto principal: pantallas como texto (`screen`, no capturas), trabajos de una llamada con `brief` y `why` después de un fallo en lugar de leer logs.
- **Divide por áreas, con encargos cortos.** Cada subagente o fork arranca con un contexto limpio y unas pocas líneas: su área y su carpeta, las reglas del prompt y qué devuelve (casos escritos, pantallas recorridas, cada pantalla que queda con lo que probó). Un fork no hereda reglas que no le escribiste: en una sesión uno leyó código del backend que tenía prohibido, porque la regla estaba en las instrucciones del principal y no en su encargo.
- **Un modelo más barato para recorrer pantallas.** Caminar flujos, escribir casos simples y correr la suite funcionan bien con un modelo más chico; armar el contexto de datos y diagnosticar fallos rinden más con uno más fuerte. Para Claude Code, `lynkeus init` instala los subagentes `lynkeus-runner` y `lynkeus-setup` con un modelo más chico.
- **Los forks no tocan estado compartido.** Si cambian datos globales o la configuración del proyecto, rompen los casos de los demás. El encargo prohíbe las dos cosas fuera de los casos `exclusive`.
- **Vuelve a correr lo que escribieron.** El principal corre los casos de cada fork en los destinos antes de contarlos.
- **No satures la máquina.** Con más `jobs` que núcleos, las corridas fueron más lentas, no más rápidas.

## Siguientes pasos

- [Agentes de IA](/es/guides/ai-agents/): conectar el servidor y darle instrucciones al agente.
- [Escribir casos](/es/guides/writing-cases/): el formato que escribe la IA.
- [Fixtures](/es/guides/fixtures/): los datos de prueba que necesita cada pantalla.
