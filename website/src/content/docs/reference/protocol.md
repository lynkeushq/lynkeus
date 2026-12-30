---
title: Protocol
description: The wire protocol between the app and its driver — handshake, requests, targets, every method and the data types — for people writing their own driver.
---

The agent inside the app and the driver outside it talk over a small JSON protocol. The `lynkeus` CLI is one driver; this page is for people who want to write another: a test runner in a language other than JavaScript, a custom harness, a bridge to another tool.

If you work in Node, you do not need this page to get started: the `lynkeus-client` package implements the driver's side, and `lynkeus-protocol` exports every type below. Read on when you need to know exactly what goes over the wire.

## The shape of the connection

The protocol is version 2. Messages are JSON, one per WebSocket message.

The roles are the reverse of what you might expect. The **driver** is the WebSocket server, and the **app** is the client: the app dials out, and nothing listens inside the app. The driver is therefore the stable side. Start it once, and every launch of the app attaches again.

| | |
|---|---|
| Where the app dials | `ws://localhost:8123` on iOS, `ws://10.0.2.2:8123` on the Android emulator. The app can be given another host and port. |
| When nobody answers | The app retries quietly: every 100 ms for the first 3 seconds after it starts or loses a connection, then with a wait that doubles each time, up to 1.5 seconds. |
| When the app does not dial at all | An app with no `token` option, or one whose value is empty, keeps its agent off and logs why (unless it was given `allowUnauthenticated`). It never opens a socket, so a driver sees the same thing as with no app running. |
| When the app connects again | A relaunched app reconnects before its old socket notices it is gone. `lynkeus-client` therefore keeps the newest connection and closes the older one; a driver of your own should do the same. Another app (another platform, or another app id) does not take the place of one that is attached and in the foreground: once both sides have proven the token, `lynkeus-client` closes the newcomer with code 1013, and it attaches when it dials again after the first one leaves. |

There are three kinds of message:

- **Events** have an `event` field. The driver sends `auth`; the app sends `hello` and `navigation`.
- **Requests** go from the driver to the app and have an `id` and a `method`.
- **Responses** go from the app to the driver and carry the same `id`.

## Handshake

### 1. The driver sends `auth`

The driver's first message on every new connection is always `auth`. It carries a `session` and a fresh `nonce`.

```json
{ "event": "auth", "session": "k3j9x0q1mfz8", "nonce": "3f9a5c0e7d21b84a6c13e0f9a2b7d845" }
```

| Field | Type | Meaning |
|---|---|---|
| `session` | string | A value that is random per driver process and the same on every connection that process accepts. The app uses it to tell a reconnect from a new driver. |
| `nonce` | string | 16 random bytes in hex, new for every connection. |

Neither side ever sends the token. Each proves that it holds it, with an HMAC-SHA256 over both nonces, so a process that merely listens on the port, or one that merely connects to it, learns nothing it can reuse.

### 2. The app answers `hello`

```json
{
  "event": "hello",
  "protocolVersion": 2,
  "agentVersion": "0.7.7",
  "platform": "ios",
  "native": true,
  "commands": ["busy", "events", "netmock", "networkBodies", "profile", "reset", "stores", "traceContext"],
  "route": "Settings.Main",
  "app": { "name": "example" },
  "nonce": "a41c7e0b93d5f268c0e1a7b4d93f6e52",
  "proof": "…"
}
```

| Field | Type | Meaning |
|---|---|---|
| `protocolVersion` | number | The protocol version the agent speaks. |
| `agentVersion` | string | The release of `lynkeus-agent` in the app. Absent from older agents. |
| `appId` | string | The app's own bundle identifier (iOS) or application id (Android). The CLI uses it to bring the app back or relaunch it when neither `app` in `lynkeus.config.json` nor `--app` gives one. Absent from older agents and from hosts with none. |
| `js` | object | How old the JavaScript the app runs is, in ms before this message: `loadedMs` since the bundle loaded, `refreshedMs` since a Fast Refresh last applied an edit (absent when none has). Ages, not instants, so a device clock that differs from the computer's does not matter. `ping` answers it too. `case run` compares it with the app's newest source file and warns when the app on a device runs older code. Absent from older agents. |
| `heartbeatMs` | number | How often the app sends `heartbeat` while it runs a command. Absent from agents that send none. |
| `platform` | string | `ios`, `android`, or whatever the host reports. |
| `native` | boolean | Whether touch synthesis is compiled in, so that presses are real touches. Debug builds only. |
| `commands` | string[] | The commands the app answers beyond the core methods: the ones it registered with `qa.register`, and the built-in ones. The driver calls them like any method. |
| `route` | string | The focused route, when a navigation adapter is configured. |
| `app` | object | Whatever the app passed as its `app` option. |
| `nonce` | string | The app's own fresh nonce. |
| `proof` | string | HMAC-SHA256 in hex, keyed by the token, of the text `lynkeus/app/<session>/<driver nonce>/<app nonce>`. |

A driver that has a token compares `proof` in constant time. If it does not match, the driver closes the socket with code 1008. Either way it drops `nonce` and `proof` before it stores or forwards the `hello`. An app that has a token sends no `hello` at all to an `auth` without a `nonce`: that is the old handshake, in which the token travelled in the clear.

Until its `hello` checks out, a new connection is only a candidate. The app that is already attached keeps the link, so a local process that connects in a loop cannot knock it off. At most 8 connections can be proving the token at once, for 5 seconds each. A refused one is closed with code 1013 and a slow one with 1008. Frames from a peer that has not proved the token are capped at 64 KiB; once it has, 32 MiB.

### 3. The driver sends `verified`

Once the app's proof checks out, the driver proves itself:

```json
{ "event": "verified", "proof": "…" }
```

`proof` is the HMAC-SHA256, keyed by the token, of `lynkeus/driver/<session>/<driver nonce>/<app nonce>`. The `app` and `driver` labels keep one side's proof from being replayed as the other's.

The app serves no request before a `verified` that checks out. Until then every request gets this error, and a `verified` that does not check out closes the socket:

```json
{ "id": 1, "error": { "message": "Not authenticated", "code": "unauthenticated" } }
```

The app is attached once `hello` has arrived and checked out. Do not send requests before you have sent `verified`.

### 4. The app sends `navigation` as it moves

Whenever the focused route may have changed, the app sends:

```json
{ "event": "navigation", "route": "Auth.Login" }
```

### 5. The app beats while it runs a command

While at least one request is in progress, the app sends this every `heartbeatMs` (1000 ms), where `running` is how many requests it is working on:

```json
{ "event": "heartbeat", "running": 1 }
```

A heartbeat proves the app's JavaScript thread is free. When a call times out, the driver uses it to say why: heartbeats came, so the command itself was still waiting; or nothing came, so that thread was blocked. In both cases the driver waits up to half the call's timeout more (10 s at most) before giving up, since the answer may still come. A driver that does not know the event ignores it.

## Requests and responses

```json
{ "id": 7, "method": "press", "params": { "testId": "next-button" } }
```

```json
{ "id": 7, "result": { "x": 201, "y": 812, "mode": "native", "element": { "i": 4, "kind": "button" } } }
```

```json
{ "id": 8, "error": { "message": "No element matches {\"testId\":\"nope\"}" } }
```

- `id` is a number the driver chooses. The app echoes it back.
- Requests can be in flight at the same time. The app answers each one when its work is done, so answers can arrive out of order.
- A method with nothing to return answers `"result": null`.
- An error has a `message` and sometimes a `code`.
- A method the app does not have answers the error `Unknown method <name>`.

### Reconnects

A development build reconnects often: on a reload, on a relaunch. A driver that wants to survive that should do what `lynkeus-client` does:

1. Keep requests that were in flight when the connection dropped.
2. When the app connects again, send `auth` with the **same** `session`.
3. After the new `hello`, send those requests again, unchanged, with their original `id`.

The app remembers its last 64 answers per session. A resent request it had already run is answered from that memory instead of being run again, which matters because a press is not something to repeat. A new `session` clears that memory, so a new driver can number its requests from 1.

## Targets

A **target** names one element. Methods that touch or look for an element take one.

```ts
type Scope = { testId: string; nth?: number } | { text: string; nth?: number };

type Target =
  | { testId: string; nth?: number; within?: Scope }
  | { text: string; nth?: number; within?: Scope }
  | { i: number }
  | { x: number; y: number };
```

| Form | Matches |
|---|---|
| `{ testId }` | The element with that `testID`. |
| `{ text }` | A control (button or input) by exact label first, then by substring. A paragraph matches only by its exact text. Matching ignores case and surrounding spaces, and looks at both the text and the accessibility label. |
| `{ i }` | The element at that index in the last `screen`. |
| `{ x, y }` | A point, in window points. |

A substring inside running copy is never a target, because tapping the center of a paragraph lands on whatever link or word sits there.

On the wire a target is always one of these objects. The spellings the CLI accepts (`#next-button`, `12`, a text in quotes of its own) are the CLI's way of writing them: it sends `'"12"'` as `{ "text": "12" }` and `12` as `{ "i": 12 }`. A driver of your own has no such ambiguity to resolve.

When several elements match:

- An element a touch can reach wins over a covered one. A covered element is returned only when nothing reachable matches.
- Ties go to the later element in the tree, because it draws on top.
- `nth` picks among the matches, counted from 0: matches of the whole text first, then matches of a part of a control's label, each group in tree order. A control's own text is not counted apart from it.
- `within` narrows the search to a scope: the element the scope names, then each container up from it, nearest first. Among the matches in the first container that has any, the one closest to the scope in tree order wins. This is how a feed of five rows with the same `like` button says which one.

Elements that are hidden are never matched, with one exception: an `inert` element still matches, because a label inside a pressable is readable even though no touch reaches it.

## Methods

| Method | Params | Result |
|---|---|---|
| [`ping`](#ping) | none | `{ pong, native, commands }` |
| [`screen`](#screen) | none | `Screen` |
| [`find`](#find) | `Target` | `Element` or `null` |
| [`press`](#press) | `Target` plus `{ holdMs?, mode? }` | `{ x, y, element?, mode }` |
| [`type`](#type) | `{ text, target?, clear?, paste?, submit? }` | `{ typed, element? }` |
| [`swipe`](#swipe) | `{ direction?, target?, distance?, from?, to?, durationMs? }` | `{ from, to }` |
| [`navigate`](#navigate-and-back) | `{ name, params? }` | `{ route }` |
| [`back`](#navigate-and-back) | none | `{ route? }` |
| [`waitFor`](#waitfor) | `{ route?, target?, anyOf?, gone?, enabled?, scroll?, timeoutMs?, since? }` | `{ route?, matched?, waitedMs, passed? }` |
| [`idle`](#idle) | `{ quietMs?, timeoutMs?, after? }` | `{ commit, idle }` |
| [`deepLink`](#deeplink) | `{ url }` | `{ opened }` |
| [`requests`](#requests) | `{ since? }` | `{ inFlight, held, requests }` |
| [`trace`](#trace) | `{ since? }` | `{ last, events, now? }` |
| [`dismissKeyboard`](#dismisskeyboard) | none | `true` |
| [`batch`](#batch) | `{ calls }` | `{ results }` |
| [`debug`](#debug) | any | what the tree walker can see |
| [An app command](#app-commands) | anything | anything |

### `ping`

Answers `{ "pong": true, "native": boolean, "commands": string[] }`. `commands` is current, so use `ping` to see commands the app registered after `hello`.

### `screen`

Answers a [`Screen`](#screen-1): the route, every element, and whether the app is busy. The whole snapshot is taken in one JavaScript tick.

### `find`

Takes a target and answers the best matching [`Element`](#element), or `null`. It also answers elements that are `covered` or `inert`, so check those fields before acting on the answer.

### `press`

Takes a target, plus:

| Param | Type | Default | Meaning |
|---|---|---|---|
| `holdMs` | number | `50` | How long the finger stays down. About 600 is a long press. |
| `mode` | `"native"` or `"js"` | `"native"` | How to press. |

It answers the point pressed, the element when the target named one, and the mode used. When the press made the app open a URL (`Linking.openURL`), it also answers it as `opened`: the browser or another app is about to be in front.

In `native` mode the app:

1. Scrolls the element into the window first, if it is known but outside it (only where touches are real).
2. Waits until the element stops moving: two identical measurements 40 ms apart, for up to 600 ms.
3. Closes the keyboard first if the target is not an input and an input has focus, since a tap outside the field would only dismiss the keyboard. Then it measures again.
4. Puts a finger down for `holdMs`.

In `js` mode the app calls the element's `onPress` directly. There is no touch, no gesture and no wait for animations. It refuses a control that is disabled or covered, so the app's own gates still mean something. Use it when you want the outcome, not the gesture.

`press` refuses a hidden element with `<target> is not presented (<reason>)`, a target that matches nothing with `No element matches <target>`, and a control under a view the app did not draw (see `Screen.system`) with `<target> is under a view the app did not draw`, which names that view's buttons when it can read them.

### `type`

| Param | Type | Default | Meaning |
|---|---|---|---|
| `text` | string | required | What to type. |
| `target` | `Target` | | A field to tap first. Without it, the text goes to the focused input. |
| `clear` | boolean | `false` | Delete the field's current value first. |
| `paste` | boolean | `false` | Insert the whole text at once. |
| `submit` | boolean | `false` | Press the return key afterwards. |

Typing goes through the platform's key input, so formatters and `onChange` behave as with a keyboard. Keys are sent 25 ms apart unless `paste` is set, because a controlled input formats on every change and keys sent faster than a render race the formatter.

### `swipe`

| Param | Type | Default | Meaning |
|---|---|---|---|
| `direction` | `"up"`, `"down"`, `"left"`, `"right"` | `"up"` with a target | Which way the finger moves. |
| `target` | `Target` | | Swipe on this element, from its center, instead of across the window. |
| `distance` | number (points) | 60% of the window that way | With a target: how far to move. |
| `from`, `to` | `{ x, y }` | | Both ends of the drag, instead of a direction. |
| `durationMs` | number | `250` | How long the drag takes. |

Give a direction, a target, or both `from` and `to`. Otherwise the method fails with `swipe needs a direction, a target, or from/to points`.

Without a target, a direction swipes across the middle of the window: from 70% to 30% of its height for `up`, from 80% to 20% of its width for `left`, and the reverse for `down` and `right`.

With a target, a drag that would leave the window is moved back inside it rather than cut short, because a touch that leaves the window is canceled.

It answers the two points actually used.

### `navigate` and `back`

`navigate` takes `{ name, params? }` and goes straight to that route through the navigation adapter. It answers `{ route }`.

`back` pops the current route and answers the route it landed on. With nothing to go back to, it fails with `Nothing to go back to`.

Both fail with `No navigation adapter configured` when the app was mounted without one.

### `waitFor`

Waits until every condition given holds.

| Param | Type | Default | Meaning |
|---|---|---|---|
| `route` | string | | The focused route must be this one. |
| `target` | `Target` | | An element must match. |
| `anyOf` | `Target[]` | | At least one of these must match. The answer says which in `matched`. |
| `gone` | boolean | `false` | Turn `target` around: wait until nothing matches it. |
| `enabled` | boolean | `false` | Require the target to be enabled, not only present: a form button that waits on its fields. With `gone`, wait until that state stops holding. |
| `scroll` | boolean | `false` | Swipe the nearest scrolling container toward the target until it is in the window. |
| `timeoutMs` | number | `5000` | Give up after this long. |
| `since` | number | | A trace sequence number, such as `last` from an earlier `trace`. With `route` alone, a route the app reached after it counts as arrived even if the app has already left it. The answer then has `passed: true`. |

`since` is for a screen that closes itself, such as a success screen that goes back after a second: it can come and go before the wait begins.

The app checks every 40 ms, inside the app, and answers the moment the conditions hold with `{ route, matched, waitedMs }`. On timeout it fails with `Timed out waiting for …`, naming the route the app was on.

With `scroll`, a target that is not mounted yet gives no direction, so the app scrolls down until the list stops moving, then back up, and gives up when that stops moving too. It swipes at most 30 times.

### `idle`

Waits until the app is quiet: no React commit and no request in flight.

| Param | Type | Default | Meaning |
|---|---|---|---|
| `quietMs` | number | `150` | No commit and no request for this long counts as settled. |
| `timeoutMs` | number | `3000` | Stop waiting after this long. |
| `after` | number | | A commit count from before the change you are waiting for. Quiet only counts once the app has committed past it. |

It answers `{ commit, idle }`. On timeout it does not fail: it answers `idle: false`. A screen with a ticking clock never settles, and that is information, not an error.

A screen that has not started looks exactly like one that has finished. Read `commit` from `screen` before the action, then pass it as `after`.

### `deepLink`

Takes `{ url }` and opens it in the app as the OS would hand it over. It answers `{ opened: url }`.

### `requests`

Answers `{ inFlight, held, requests }`: how many HTTP requests are in flight, how many more are held by a `netmock` hold (not counted in `inFlight`, and not waited for by `idle`), and the recent ones as [`RequestRecord`](#requestrecord)s. With `since`, only requests whose `id` is greater.

The app keeps the last 200 requests. It records no headers and no bodies, unless a driver turned on the `networkBodies` command; then the requests that follow keep both, with secrets replaced by `…` and each body cut at 16,000 characters.

A value is replaced when its name reads as a secret. The name is split into words, in any spelling (`access_token`, `accessToken`, `X-Api-Key`). It counts when it has a word such as `password`, `pwd`, `passphrase`, `pin`, `otp`, `token`, `secret`, `cookie`, `authorization`, `credentials`, `jwt`, `csrf`, `cvv`, `iban`, `seed` or `mnemonic`, a compound such as `apiKey`, `accessToken`, `sessionId` or `authCode`, or `auth` inside a longer name. A name that only contains such letters (`item`, `cache`, `sort`, `monkey`, `statusCode`) or that describes a secret (`tokenCount`, `passwordLength`) stays readable. The same rule covers the app's console and error lines, analytics events and store changes.

It also looks inside values: a URL's query, JSON kept as text and `name=value` pairs in a string, header lists written as `{ name, value }` objects, `Authorization: Basic` and `Bearer` credentials, JWTs, the `user:pass` of a URL, and the segment after a path word such as `token`, `session` or `code` (12 characters or more, or 4 to 8 digits for a code, `otp` or `pin`). A body that is not JSON and has a secret-looking key is replaced whole by `[unparsed body redacted]`.

### `trace`

Answers `{ last, events, now }`: the sequence number of the newest entry, the recent entries as [`TraceEvent`](#traceevent)s, and the app's clock as it answered, which the entries' `t` are on (`now` from agent 0.7.7). With `since`, only entries whose `seq` is greater. The app keeps the last 500.

Pass the `last` you got as the next `since` to read only what is new.

### `dismissKeyboard`

Closes the keyboard and answers `true`.

### `batch`

Takes `{ calls: [{ method, params? }] }` and runs the calls in order, in one round trip. It answers `{ results }`, one per call. It stops at the first error, and the whole request then answers that error.

```json
{ "id": 12, "method": "batch", "params": { "calls": [
  { "method": "press", "params": { "testId": "next-button" } },
  { "method": "waitFor", "params": { "route": "Settings.Main" } },
  { "method": "screen" }
] } }
```

### `debug`

Answers what the agent's tree walker can see. It is for diagnosing the agent itself, and its shape is not part of the contract.

### App commands

Any method name that is not a core method is looked up among the app's commands: the ones it registered with `qa.register`, and the agent's own (`events`, `stores`, `profile`, `traceContext`, `networkBodies`, `netmock`, and `analytics` and `logs` where the agent can serve them). See the [Agent API](/reference/agent-api/#commands-every-app-answers).

`reset` is special. The app runs its own `reset` command if it registered one, and then the agent returns the navigation to its initial route. `reset` therefore never answers `Unknown method`.

### Host commands

A host that stands in for the device (the headless host, or a host of your own) registers commands of its own, and `hello` lists them. A driver looks for a command in `commands` before it calls it. These are the ones `lynkeus case run` uses when they are there.

| Command | Params | Answer |
|---|---|---|
| `record` | `{ path, fps, scale? }` | Starts filming the case to `path`, an MP4. `scale` is pixels per point, for a host that films at more than one size. |
| `record` | `{ frames: true }` | `{ frames }`: how many frames the film has so far. The runner divides by `fps` to say at what second each step began. |
| `record` | `{ stop: true }` | Stops filming. `{ bytes }`: the size of the film. |
| `record` | `{ read: offset }` | `{ data, done }`: the next piece of the film from `offset`, base64-encoded. `done` is true on the last piece. |
| `memory` | none | On the headless host: `{ heapUsedMb, heapTotalMb, heapLimitMb, rssMb, … }`, read after a garbage collection. `heapLimitMb` is where Node gives up. |

`record { read }` exists for a host that runs on another machine than the driver. The path the driver gave is a path on the driver's machine, so the host films where it can and hands the film over a piece at a time once `stop` has said how big it is. A film that does not arrive whole is left out of the report; it never fails the case. Since 0.6.0.

### Mocked answers

A request that a rule answered instead of the server, or whose answer a rule lost, is marked `mocked: true` in its [`RequestRecord`](#requestrecord) and its trace entry. A driver reading why a case failed should not blame the backend for it: the case made that answer.

The agent marks what its own `netmock` answers. A layer below the agent, which the agent cannot see into (the headless host's network fence, a host's own `netmock`), marks its answers by adding the response header `x-lynkeus-mocked` with any value, and the agent records the request as mocked when it sees the header. A host of your own that answers requests should do the same. Since 0.6.0.

## Data types

### `Screen`

```ts
type Screen = {
  route?: string;
  params?: unknown;
  path: string[];
  elements: Element[];
  commit: number;
  busy: boolean;
  window: { w: number; h: number };
  presenting?: { i: number; modal: boolean; testId?: string };
  system?: { frame: { x: number; y: number; w: number; h: number } };
  costMs: number;
};
```

| Field | Meaning |
|---|---|
| `route`, `params` | The focused route and its params, when a navigation adapter is configured. |
| `path` | Route names from the root navigator down to the focused screen. |
| `elements` | Every element, in tree order. A later element draws on top of an earlier one. |
| `commit` | React commits since the agent started. A change means the UI rendered again. |
| `busy` | True while requests are in flight, or while the app's `busy` command says so. |
| `window` | The window's size, in points. |
| `presenting` | The layer on top, when the app is presenting one over its screen: a sheet, a dialog. |
| `system` | A view the app's React tree did not draw is in front of it, over this frame: a system alert or prompt, a native SDK's sheet. Its words are the elements marked `system`. There are none when another process draws it (iOS's "Save Password?"), and then no touch from inside the app reaches it. |
| `costMs` | Milliseconds the app spent building this snapshot. |

### `Element`

```ts
type Element = {
  i: number;
  kind: 'button' | 'input' | 'text' | 'scroll' | 'switch' | 'image' | 'view';
  frame: { x: number; y: number; w: number; h: number };
  enabled: boolean;
  depth: number;
  testId?: string;
  text?: string;
  accessibilityLabel?: string;
  value?: string;
  placeholder?: string;
  font?: { size: number; bold?: boolean };
  focused?: boolean;
  parent?: number;
  tag?: number;
  covered?: boolean;
  hidden?: 'a11y' | 'inert' | 'behind-modal' | 'behind-overlay';
  offscreen?: boolean;
  texts?: { text: string; frame: { x: number; y: number; w: number; h: number } }[];
  system?: boolean;
};
```

| Field | Meaning |
|---|---|
| `i` | The element's index in tree order. |
| `kind` | What it is. |
| `frame` | Where it is, in window points, transforms included. |
| `enabled` | False for a disabled control. |
| `depth` | Its nesting among the listed elements. |
| `text` | The rendered text of a `text` element, or the label of a button or input. |
| `value` | An input's value: what its native field holds. Masked with `•` when the field is a secure entry. |
| `font` | The size the text is set in, in points, and whether it is bold. `lint` uses it to tell large text from ordinary text when it judges contrast. |
| `parent` | The index of the nearest listed ancestor. |
| `tag` | The React native tag of the host view. |
| `covered` | A touch at its center would not reach it: something is on top. |
| `hidden` | It is mounted but the app is not presenting it, and why. |
| `offscreen` | Its frame lies outside the window: it is on screen only after scrolling. |
| `system` | The words of a view the app did not draw (see `Screen.system`), listed after the app's own elements. A press by text reaches its buttons. |
| `texts` | On a control that holds more than one piece of text (a card with a name and a balance), each piece and its frame. They are not elements: `see` and `find` still match the control's `text`. |

`covered` and `hidden` mean different things, and both are reported.

`covered` answers "would a finger land on something else?". It comes from a native hit test at the element's center, when the native module is available, in whichever of the app's windows is in front at that point: an alert or a prompt in a window of its own covers what is under it, the keyboard does not. On Android the test asks React Native what a touch at that point would stop at, so a view that is drawn over the control but takes no touches, such as the invisible debugging overlay of a development build, does not cover it; the native views of the window outside React Native (the system bars' backgrounds) count only when they would take the touch, and a `Modal`'s controls are tested in the dialog window that shows them.

:::note[Since 0.3.0]
Two reads moved to the native module in 0.3.0, and both need the app rebuilt after `lynkeus-agent` is updated. `value` was read from React's props, so a field with no `value` prop read as empty after typing and one with a `defaultValue` kept reading as that; an app that has not been rebuilt still answers that way. On Android, `covered` was true for any visible view over the point, which in a development build was every control.
:::

`hidden` answers "is this on screen at all?", and it is the stronger of the two. It is read from the structure of the tree, so a host with no layout answers the same as a device.

| `hidden` | Meaning |
|---|---|
| `a11y` | Hidden from assistive technology, so presented to no one. |
| `inert` | `pointerEvents: 'none'` on it or on an ancestor: no touch can reach it. |
| `behind-modal` | Outside the subtree that declared itself modal. |
| `behind-overlay` | Outside the last full-window layer the app mounted at its root. |

A view counts as full-window in either of two ways, because apps write it both ways: four insets at or below zero, or both extents at `'100%'` with no inset pushing the view off its corner.

### `RequestRecord`

```ts
type RequestRecord = {
  id: number;
  method: string;
  url: string;
  status?: number;
  startedAt: number;
  ms?: number;
  error?: string;
  mocked?: boolean;
  request?: Exchange;
  response?: Exchange;
};

type Exchange = { headers?: Record<string, string>; body?: string; truncated?: boolean };
```

`id` rises as requests start, and keeps rising when the app reloads its JavaScript, so a driver that asks for the requests after the last `id` it saw still gets the new ones. Compare ids; do not count on them starting at 1. `status` and `ms` are absent while the request is in flight. A request that failed before it got an answer has `status: 0` and an `error`. `mocked` is true when a rule answered or lost it (see [Mocked answers](#mocked-answers)). `request` and `response` are there only while `networkBodies` is on.

### `TraceEvent`

Every entry has `seq` (a sequence number) and `t` (a timestamp in milliseconds), plus the fields of its `kind`.

| `kind` | Fields | Recorded when |
|---|---|---|
| `route` | `route?`, `path` | The focused route changed. |
| `request` | `method`, `url`, `status?`, `ms?`, `error?`, `mocked?` | A request finished. |
| `store` | `store`, `changed` | A store observed with `qa.observe` changed. `changed` maps each top-level key that changed to `{ from, to }`. The two values are kept short: an object as its number of keys (`{3}`), an array as its length (`[12]`), a string over 80 characters cut, and the value of a key named like a secret (`token`, `password`, `session`, …) as `…`. The `stores` command returns the state without shortening it, with secrets replaced the same way. |
| `event` | `name`, `props?`, `route?` | The app reported an analytics event through `qa.event`. |
| `command` | `method`, `ms`, `error?`, `target?`, `direction?` | The driver ran a method that acts. Reads such as `screen`, `find` and `waitFor` are left out, unless they fail. A `swipe` of a target carries the `target` and `direction` it was given, so a recording can draft it as a step (agent 0.7.7 and later). |
| `touch` | `x`, `y`, `testId?`, `text?`, `route?`, `moved?` | A person touched the screen, on a device build mounted with `auto()`. The control is the one the native hit test says the touch reached, so a sheet or modal comes before what it covers. `moved` is how far, in points, the finger went from where it came down (agent 0.7.7 and later). |
| `stall` | `renders`, `windowMs`, `component?` | The headless host broke a runaway render loop. |
| `crash` | `message`, `stack?`, `route?` | Something threw where nothing caught it, and the screen may be gone. |

## The run directory

The protocol package also defines what `lynkeus case run --out <dir>` writes, so that a report, a dashboard or a script can read a run without knowing how it was made.

| File | Content |
|---|---|
| `run.json` | A `RunManifest`: when the run started and ended, what the app ran on, the git branch and commit, the `launch` facts (seed, locale, time zone, epoch) the run asked for, the totals. |
| `cases.jsonl` | One `RunCase` per line, one line per attempt, in the order they ran. |
| `progress.ndjson` | One event per line as the run goes: the run with its cases, each case as it starts and ends, each step. `lynkeus case status` reads it. It is not part of `RUN_SCHEMA`. |
| `<case id>/…` | What a case's steps point at: frames and a film. |

The types are `RunManifest`, `RunCase`, `RunStep`, `RunEvent` and `RunBackendSpan`, exported by `lynkeus-protocol` together with `RUN_SCHEMA`, which is `1` and is written to `run.json` as `schema`.

Two rules protect readers:

- A field is only ever added. Anything that would change the meaning of an existing field raises `RUN_SCHEMA`. A reader should refuse a schema it does not know.
- `run.json` is written when the run starts and again when it ends. A run that was cut short has no `finishedAt` and no `totals`.

A `RunCase` carries `version`, a hash of what the case ran (its steps and the macros they call, read from the file as it was, committed or not), so a reader does not compare runs of different versions of a case.

A step (`RunStep`) carries `section` (`setup` or `steps`) and, since 0.6.0, `heading`: the numbered section of the case's steps it falls under, read from the comment that opens it. `# 3 A wrong PIN` in the case gives `heading: "3 A wrong PIN"`. A step before the first numbered comment, and every setup step, has none.

See [Reports](/guides/reports/) for what each file is used for.

## A driver in Node

`lynkeus-client` is the driver the CLI is built on.

```ts
import { AgentServer } from 'lynkeus-client';

const server = new AgentServer({ port: 8123, token: process.env.LYNKEUS_TOKEN });
await server.listen();
await server.waitForApp();
await server.call('press', { testId: 'get-started-button' });
const screen = await server.call('screen');
await server.close();
```

| Option | Default | Meaning |
|---|---|---|
| `port` | `8123` | The port to listen on. |
| `host` | `127.0.0.1` | The address to listen on. |
| `token` | none | Must match the app's token. |
| `reconnectGraceMs` | `2500` | How long requests in flight wait for the app to reconnect before they fail. |
| `goneMs` | `10000` | How long calls wait for an app that left to dial back in, from when it left, before they fail with code `gone`. |
| `stillRunning` | none | An async function that says whether the app's process still runs, asked once `goneMs` has passed. When it does, the app is loading or reloading its JavaScript, and calls wait up to `reloadMs` from when it left, then fail with code `loading`. The CLI asks the Simulator (`launchctl list`) or the device (`pidof`). |
| `reloadMs` | `60000` | How long calls wait for an app whose process still runs, from when it left. |
| `accepts` | any app | A function of the app's `hello` that says whether this server drives it, such as `(hello) => hello.platform === 'android'`. Servers in one process may then share a port: each app goes to the server that accepts it, else to the one without `accepts`, and an app no server takes is let go. All of them must hold the same token. This is how `case run --on ios,android` keeps the iOS Simulator's app and the emulator's attached at once (it runs their cases in turn). |

| Member | Meaning |
|---|---|
| `listen()` | Starts listening. Fails with code `port-in-use` when the port is taken. |
| `waitForApp(timeoutMs = 15000)` | Resolves with the app's `hello`. |
| `call(method, params?, timeoutMs = 20000)` | Sends a request and resolves with its result. Rejects with an `AgentError`, whose `code` is `timeout`, `disconnected`, or the code the app sent. |
| `connected`, `hello` | Whether an app is attached, and what it said. |
| `expectBack(ms)` | The app was started again on purpose (a relaunch): calls wait up to `ms` from now for its `hello`, whatever `goneMs` says. |
| `close()` | Stops listening and fails the requests in flight. |
| Events | `hello`, `navigation` and `disconnected`. |
