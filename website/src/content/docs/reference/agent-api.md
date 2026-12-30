---
title: Agent API
description: Everything lynkeus-agent exports — auto, the Lynkeus component and its props, qa.register, qa.observe, qa.event and navigation adapters.
---

The **agent** is the part of Lynkeus that lives inside your app: the `lynkeus-agent` package. It reads the screen, synthesizes touches and answers the driver. This page documents what the package exports and what each option does. It is for the developer who mounts the agent and exposes app commands to tests.

For a step-by-step installation, see [Install in a React Native app](/getting-started/installation-react-native/) or [Install in an Expo app](/getting-started/installation-expo/).

## Two ways to mount

The agent has to be mounted once. There are two ways, and they can coexist: the first one to start owns the connection and the second stays quiet.

| | `auto()` | `<Lynkeus>` |
|---|---|---|
| Where it goes | One line in the entry file, before `registerComponent`. | A component under your navigation container. |
| Navigation | Finds a React Navigation container by itself. | You pass an adapter. |
| Traces a person's touches (for `lynkeus record`) | Yes | No |
| Measures render time (for `lynkeus profile`) | Yes | No |
| Use it when | You use React Navigation, or no router. | You need an adapter for another router. |

## `auto(options)`

```js title="index.js"
import { auto } from 'lynkeus-agent/auto';

auto({ token: process.env.LYNKEUS_TOKEN });
```

`auto` is imported from `lynkeus-agent/auto`, not from the package root. Call it before `AppRegistry.registerComponent`. It renders nothing on any screen.

It wraps the app's root through `AppRegistry` and looks for a React Navigation container in the tree, so no ref has to be passed around. If the app or another library already installed a root wrapper, `auto` keeps it and nests inside it.

Calling `auto` a second time does nothing. Calling it with `enabled` false does nothing at all.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | `enabledByDefault()`: true in a dev build and on Lynkeus FastSim, false in a store build | Whether the agent runs at all. |
| `token` | string | none | The shared secret. The driver and the agent prove to each other that they hold it; neither sends it. Without one the agent stays off. See [The token option](#the-token-option). |
| `allowUnauthenticated` | boolean | `false` | Serve any driver that connects, with no token. For an isolated test environment only. See [The token option](#the-token-option). |
| `host` | string | `localhost`, or `10.0.2.2` on Android | Where the driver listens. |
| `port` | number | `8123` | The driver's port. |
| `app` | object | none | A free-form description of the app, sent to the driver when the app attaches: name, version, environment. |
| `reconnectMs` | number (ms) | `1500` | The longest wait between two attempts to reach the driver. |
| `discoverEveryMs` | number (ms) | `250` | How often to look for the navigation container until it is found. The search stops after 20 seconds. |
| `onError` | `(error, context) => void` | none | Called when something fails inside the connection. The app itself stays quiet. |

`auto` takes every prop of `<Lynkeus>` except `navigation`, which it finds by itself, plus `discoverEveryMs`.

### The token option

The agent never serves a driver it has not authenticated. `token` and `allowUnauthenticated` decide what happens.

| What the app passes | What the agent does |
|---|---|
| A non-empty string | Serves only a driver that proves it holds the same value. |
| No `token`, or one that is empty or `undefined` | Stays off, and logs why. It serves nobody. |
| No `token` and `allowUnauthenticated: true` | Serves any driver that connects. |

An empty token is what happens when the app reads a variable that never reached the bundle. The agent does not treat it as "no token, serve anyone": an app that asked for protection and did not get the value must not end up serving whoever connects. A missing token behaves the same way, so an app that calls `auto()` and nothing else is off until it is given one. `allowUnauthenticated: true` turns that protection off. Use it only where no other process can reach the port, such as an isolated test environment, because any local process can then drive the app. The line the agent writes to the app's log, with `console.warn`, is:

```text
lynkeus: the app passed a token and it is empty (or no token at all), so the agent stays off. React Native gives the app no environment: add 'lynkeus-agent/babel' to the plugins in babel.config.js and start Metro with LYNKEUS_TOKEN set (after a change, with --reset-cache). In Expo, name the variable EXPO_PUBLIC_LYNKEUS_TOKEN.
```

The same applies to the `token` and `allowUnauthenticated` props of `<Lynkeus>`.

:::note[Since 0.3.0 and 0.7.0]
Before 0.3.0 an empty token meant "no token", and the agent served any driver that connected. From 0.3.0 an empty token kept the agent off, but an app that passed no `token` still served anyone. From 0.7.0 that is off too, unless `allowUnauthenticated` is true.
:::

### `lynkeus-agent/babel`

React Native gives the app no environment. `process.env.LYNKEUS_TOKEN` is `undefined` inside a bundle unless something writes the value there. `lynkeus-agent/babel` is a Babel plugin that does: wherever the app's code reads `process.env.LYNKEUS_TOKEN`, it writes the project's token. That is the value the variable has in Metro's environment, else the one `lynkeus init` wrote to `.lynkeus/token`.

```js title="babel.config.js"
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: ['lynkeus-agent/babel'],
};
```

| | |
|---|---|
| What it rewrites | The expression `process.env.LYNKEUS_TOKEN`, and nothing else. |
| When | In a development bundle only. A release bundle is left alone, so the token is never written into one. |
| When there is no token | Neither the variable nor `.lynkeus/token` holds one: it rewrites nothing. The expression stays `undefined` in the app, and the agent stays off as described above. |
| Who adds it | `lynkeus init`, or you by hand. |
| Expo | Not needed. An Expo app reads `EXPO_PUBLIC_LYNKEUS_TOKEN`, which Expo inlines itself; `lynkeus init` writes it to `.env.local`. |

Metro keeps what it has transformed, so after the token changes, start it once with `--reset-cache`. Available since 0.3.0.

## `<Lynkeus>`

```tsx title="App.tsx"
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { Lynkeus, enabledByDefault, reactNavigationAdapter } from 'lynkeus-agent';

const App = () => {
  const ref = useNavigationContainerRef();
  return (
    <NavigationContainer ref={ref}>
      <RootNavigator />
      <Lynkeus
        navigation={reactNavigationAdapter(ref)}
        enabled={enabledByDefault() && config.ENV !== 'prod'}
        token={process.env.LYNKEUS_TOKEN}
        app={{ name: 'myapp', env: config.ENV }}
      />
    </NavigationContainer>
  );
};
```

Mount it once, anywhere under your navigation container. It renders nothing.

The client, which is everything that reads the screen and talks to the driver, is loaded only when `enabled` is true. That holds whichever way the app imports the package and whatever Metro is configured to inline, so a release bundle never evaluates it. Since 0.3.0 this includes an app that imports `<Lynkeus>` from the package root and leaves it disabled; before, that import evaluated the client unless Metro inlined its requires.

The options are read once, when the component mounts. Changing `host`, `port` or `token` on a later render has no effect; changing `enabled` or `navigation` restarts the connection.

### Props

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | `enabledByDefault()` | Whether the agent runs at all. Gate it further on your environment with `enabledByDefault() && config.ENV !== 'prod'`: a debug build that talks to production is not a test surface. Do not use `__DEV__` alone; it is false on FastSim. |
| `navigation` | `NavigationAdapter` | none | How the agent reads and drives your router. Without one you still get the screen, touches and waits, but no routes. |
| `host` | string | `localhost`, or `10.0.2.2` on Android | Where the driver listens. |
| `port` | number | `8123` | The driver's port. Change it on both ends to run several apps on one machine. |
| `token` | string | none | The shared secret. When set, the driver must present it before any command is served, which keeps other local processes from driving the app. The CLI reads its copy from `LYNKEUS_TOKEN`, else from `.lynkeus/token`. Passed but empty, it keeps the agent off; see [The token option](#the-token-option). |
| `app` | object | none | A free-form description sent when the app attaches. `lynkeus hello` prints it. |
| `reconnectMs` | number (ms) | `1500` | The longest wait between two attempts to reach the driver. For 3 seconds after the app starts or a connection drops, it retries every 100 ms; after that each wait doubles, up to this value. |
| `onError` | `(error, context) => void` | none | Called when something fails inside the connection. |
| `backend` | `Backend` | the device backend | Where the app runs and how it is touched. For hosts; an app does not set it. |
| `createSocket` | `(url) => Socket` | the global `WebSocket` | How to open the connection. For hosts; an app does not set it. |

## `qa`

`qa` is how your app adds to the agent: commands only the app can run, stores worth watching, and analytics events.

```ts
import { qa } from 'lynkeus-agent';
```

Call these at module level or during startup, and do not put them inside `if (__DEV__)`. They work whether or not the agent is enabled, and they are safe in a production build: registering only keeps the function in memory. Nothing calls it, opens a connection or reads the screen unless the agent is enabled and a Lynkeus driver connects.

[Lynkeus FastSim](/guides/fastsim/) runs a release bundle, where `__DEV__` is false. A command registered behind that check is missing there, and a case that calls it fails with `the app registered no command <name>`, followed by the ones it did register, or `no command reset registered` for `reset`. The error then adds that the app runs from a release bundle.

### `qa.register(name, handler)`

Exposes something the app can do to whoever drives it.

```ts
qa.register('reset', async () => {
  await session.logout();
  await cache.clear();
});
qa.register('busy', () => queryClient.isFetching() > 0);
qa.register('setFlag', ({ name, on }) => flags.override(name, on));
```

| Parameter | Type | Meaning |
|---|---|---|
| `name` | string | The command's name. It must start with a letter and may contain letters, digits, `_`, `.` and `-`. Any other name throws `Invalid command name "<name>"`. |
| `handler` | `(params) => unknown \| Promise<unknown>` | What runs. It receives the params the driver sent and its return value is the answer. |

It returns a function that removes the command again. Registering a name twice replaces the earlier handler.

A registered command is reachable three ways:

```bash
lynkeus call setFlag '{"name":"new-checkout","on":true}'
```

```yaml
- app.call: { command: setFlag, params: { name: new-checkout, on: true } }
```

and, from your own driver, as a protocol method of that name. `lynkeus hello` lists what the app registered.

#### Two names that mean something

Drivers look for two command names. Neither is required.

| Command | Contract | Why |
|---|---|---|
| `reset` | Leave the app as freshly installed: log out, clear storage and caches. | A driver calls it before each test, and `lynkeus launch --clean` calls it too. A stale query cache is the most common bug between tests. After your handler runs, the agent also sends the navigation back to its initial route. |
| `busy` | Return `true` while the app's data layer has work in flight. | It lets a driver wait for data instead of for a timer. The agent already counts HTTP requests in flight; `busy` adds what it cannot see. |

#### Commands every app answers

The agent answers some commands of its own. Registering the same name in your app replaces the built-in one.

| Command | Params | Answer |
|---|---|---|
| `events` | `{ clear?: boolean }` | The analytics events recorded with `qa.event`, oldest first. `clear` empties the buffer after reading. |
| `stores` | `{ name?: string }` | Without a name, `{ stores: [...] }`: the names observed with `qa.observe`. With a name, that store's state. |
| `profile` | `{ action?: 'start' \| 'stop' }` | Render time per route. See `lynkeus profile`. |
| `traceContext` | `{ traceparent: string \| null }` | Sets the W3C trace context the agent adds to the app's requests. `lynkeus case run --traces` uses it. |
| `networkBodies` | `{ on: boolean }` | While on, the request log keeps each request's headers and body and the answer's, with secrets hidden. `case run` turns it on for a run that keeps evidence. |
| `netmock` | `{ action?: 'add' \| 'clear' \| 'list', method?, path, status?, body?, headers?, delayMs?, times?, lost? }` | Answers matching requests in the app, before they reach the network. `lynkeus mock` and a case's `app.mock` send it. A host that stands in for the network answers it itself. |
| `socketmock` | `{ action?: 'add' \| 'release' \| 'clear' \| 'list', socket, message?, does?: 'hold' \| 'drop' \| 'patch', patch?, remove?, times? }` | Holds, drops or changes the messages a WebSocket brings the app, on every host. `lynkeus mock --socket` and a case's `app.mock` with `socket` send it. |

Two more are answered only where the agent can do the work:

| Command | Params | Answer |
|---|---|---|
| `analytics` | `{ take?: boolean }` | What the app told the analytics SDKs the agent could wrap (Mixpanel, AppsFlyer, Firebase Analytics, and every call to Sentry, Datadog, Intercom and Crashlytics), oldest first. `take` empties the buffer after reading. |
| `logs` | `{ take?: boolean }` | What the app printed with `console` and the errors nothing caught, oldest first. `take` empties the buffer after reading. |

A host that keeps these itself, such as the headless host, answers them in the agent's place.

On a simulator, an emulator or a phone, a `netmock` rule with `lost: true` sends the request and loses only its answer: the server gets it and acts on it, and the app sees `Network request failed`. This is what the hosts do too. Before 0.6.0 the agent failed the request without sending it. A request a rule answered or lost is marked `mocked` in the request log and the trace. Rules on a device do not take `sticky`: they stay until `lynkeus mock --clear`, or until the app's JavaScript reloads.

### `qa.unregister(name)`

Removes a command by name.

### `qa.commands()`

Returns the names of every command the app answers, sorted: your own and the built-in ones.

### `qa.observe(name, store)`

Puts a store in the trace, so that a failure report says what the app believed at that moment, not only what it painted.

```ts
qa.observe('session', useSessionStore);
```

| Parameter | Type | Meaning |
|---|---|---|
| `name` | string | What the store is called in the trace and in the `stores` command. |
| `store` | `{ getState(), subscribe(listener) }` | Anything with these two methods: a Zustand store, a Redux store. `subscribe` must call the listener on every change and return an unsubscribe function. The agent reads the new state from `getState()`, so the listener needs no argument. |

It returns a function that stops observing.

Two things follow from observing a store:

- Every change adds a line to the trace with the top-level keys that changed, each with its value before and after. The values are kept short, as the table below shows, because a trace is part of what a report uploads.
- `lynkeus call stores '{"name":"session"}'` reads the store's state: none of the shortening below applies to it, but values named like a secret still read `…`. The state is cut only to four levels deep and 50 items per array, and functions are left out.

| A top-level value that is | Appears in the trace as |
|---|---|
| An object | Its number of keys, such as `{3}`. |
| An array | Its length, such as `[12]`. |
| A string longer than 80 characters | Its first 80 characters, then `…`. |
| Under a key named like a secret | `…`, whatever the value. |
| Anything else (a number, a boolean, a short string) | Itself. |

A key is named like a secret when its words say so: `password`, `pwd`, `pin`, `otp`, `token`, `secret`, `apiKey`, `accessToken`, `sessionId`, `authCode` and similar, in any spelling. Names that only contain such letters (`item`, `cache`, `sort`) stay readable.

:::note[Since 0.3.0]
Redux stores work since 0.3.0. Before, the agent read the new state from the listener's argument, which Zustand passes and Redux does not, so every key of a Redux store was traced as changing to nothing. The masking of secret-named keys and the cut at 80 characters also arrived in 0.3.0.
:::

:::tip
Call `qa.observe` before your app subscribes to the store itself. Stores notify listeners in the order they subscribed and stop at the first one that throws, so an app listener that fails would otherwise hide the change from the trace.
:::

### `qa.event(name, props, route)`

Records an analytics event. Call it from wherever your app reports to its analytics.

```ts
export const track = (name: string, props?: Record<string, unknown>) => {
  analytics.track(name, props);
  qa.event(name, props);
};
```

| Parameter | Type | Meaning |
|---|---|---|
| `name` | string | The event's name. |
| `props` | object | Optional. The event's properties. |
| `route` | string | Optional. The route the event belongs to. |

The event goes into the trace and into a buffer of the last 500 events. Tests read the buffer with `app.event` steps, and `lynkeus call events` prints it. See [Analytics events](/guides/analytics-events/).

An app that already keeps its own buffer of events can register an `events` command that returns it, in place of calling `qa.event`.

### `qa.setNavigation(adapter)`

Remembers a navigation adapter. `<Lynkeus>` calls it for you; an app does not need to.

## Navigation adapters

A **navigation adapter** tells the agent how to read and drive your router. Routes in `lynkeus screen`, `lynkeus wait <Route>`, `lynkeus nav` and `lynkeus back` all go through it. Without an adapter the agent still reads the screen and touches it, but there are no routes.

### `reactNavigationAdapter(ref)`

The adapter for React Navigation. Pass it the ref of your `NavigationContainer`.

```tsx
const ref = useNavigationContainerRef();
<Lynkeus navigation={reactNavigationAdapter(ref)} />
```

`auto()` builds this adapter by itself. In an Expo app that uses expo-router, `auto()` recognizes the router's routes too.

### `noNavigation`

The adapter used when you pass none. It reports no route, and `navigate` and `back` fail with `No navigation adapter configured`.

### Writing an adapter

For another router, pass an object with this shape:

```ts
type NavigationAdapter = {
  isReady(): boolean;
  currentRoute(): { name: string; params?: unknown } | undefined;
  path(): string[];
  navigate(name: string, params?: object): void;
  canGoBack(): boolean;
  goBack(): void;
  resetToRoot?(): void;
  resetTo?(name: string, params?: object): void;
  subscribe(listener: () => void): () => void;
};
```

| Member | Meaning |
|---|---|
| `isReady()` | Whether the router can answer yet. |
| `currentRoute()` | The focused route and its params, or `undefined`. |
| `path()` | Route names from the root navigator down to the focused screen. |
| `navigate(name, params)` | Go to a route. `lynkeus nav` calls it. |
| `canGoBack()`, `goBack()` | `lynkeus back` calls them. |
| `resetToRoot()` | Optional. Go back to the initial route. Called on `reset`, so that a host that does not relaunch the app starts each test clean. |
| `resetTo(name, params)` | Optional. Replace the whole stack with one route, as an app does after login. |
| `subscribe(listener)` | Call `listener` whenever the focused route may have changed. Return an unsubscribe function. |

## LogBox

In a development build the agent reads React Native's LogBox. When LogBox is on screen, `screen` carries a `logbox` field: whether the full-screen inspector or the notification bar is showing, the level (`warn`, `error`, `fatal` or `syntax`), the message, and how many logs LogBox holds. A driver turns the notification bar off while it is connected (`LogBox.ignoreAllLogs`); the inspector that a render error or an uncaught exception opens still comes up.

The agent also answers a `logbox` command. `{ "dismiss": true }` closes LogBox once. `{ "keepOut": true }` closes it each time it comes up until the app restarts, which is what `"logbox": "dismiss"` in `lynkeus.config.json` asks for. Every call answers with what LogBox showed and the agent closed since the previous call, so the errors reach the report. Release builds have no LogBox and do not list the command.

## What the agent keeps in memory

The agent records three things as the app runs, each in a buffer that drops its oldest entry when full.

| Buffer | Size | Holds |
|---|---|---|
| Trace | 500 entries | Routes, requests, store changes, analytics events, commands, touches. |
| Requests | 200 entries | Method, URL, status and duration of each HTTP request, and whether a mock answered it. |
| Events | 500 entries | What `qa.event` recorded. |

Requests are recorded without headers and without bodies, and sensitive query values are redacted. The one exception is a driver that turns `networkBodies` on, as `case run` does for a run that keeps evidence: the requests that follow keep their headers and bodies, with values under secret-looking keys (passwords, tokens, PINs, card numbers, cookies) replaced by `…` and each body cut at 16,000 characters. See [Security](/security/).

## Other exports

These exist for people who host the app themselves or write tooling on top of the agent. An app does not need them.

| Export | From | Purpose |
|---|---|---|
| `enabledByDefault()` | `lynkeus-agent` | What `enabled` defaults to: true in a development build and on Lynkeus FastSim, false anywhere else. Combine it with your own check, `enabledByDefault() && config.ENV !== 'prod'`, so the gate never turns the agent on where the default keeps it off. |
| `start(options)` | `lynkeus-agent` | Starts the connection without a component. Returns a stop function. Like `createHandlers` and `dispatch`, it loads the client when it is called, not when the package is imported. |
| `host` | `lynkeus-agent` | For whatever speaks for the app instead of the agent's own connection, such as the headless host: claim the connection, hook into `reset`. |
| `createHandlers`, `dispatch` | `lynkeus-agent` | The handlers behind each protocol method. |
| `traceRecord` | `lynkeus-agent` | Adds an entry to the trace. |
| `PROTOCOL_VERSION` | `lynkeus-agent` | The protocol version the agent speaks. |
| `autoWrapper()` | `lynkeus-agent/auto` | The root component `auto()` installed, if any. |

The package also exports the protocol's TypeScript types: `Screen`, `Element`, `Target`, `HelloEvent` and the rest. They are described in the [Protocol reference](/reference/protocol/).
