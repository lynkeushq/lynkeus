---
title: Configuration
description: Every key of lynkeus.config.json, with its type, its default and what it changes.
---

`lynkeus.config.json` holds what you would otherwise repeat as flags or environment variables on every invocation, and the few things only your project knows: which controls a crawl must never press, how tests prepare the backend, what language the app speaks. This page lists every key.

The file is optional. Every key is optional too.

## Where the file lives

The CLI reads `lynkeus.config.json` from the app's folder: the current folder, or the one given with `--root`.

A second file can be layered on top. When `LYNKEUS_CONFIG` names a file, Lynkeus reads it after the app's own, and each top-level key it defines replaces the app's key of the same name. This is for teams that keep tests and fixtures in a repository of their own. Paths under `cases` are relative to the file that declares them.

A file that is not valid JSON stops the command with the file's path and the parser's message.

## Precedence

For a value that can come from three places, flags win over the environment, and the environment wins over the file.

| Value | Flag | Environment variable | Config key | Default |
|---|---|---|---|---|
| Simulator | `--device` | `LYNKEUS_DEVICE` | `device` | the first booted simulator |
| App id | `--app` | `LYNKEUS_APP_ID` | `app` | none |
| Attach timeout | `--attach-timeout` | `LYNKEUS_ATTACH_TIMEOUT_MS` | `attachTimeout` | `15000` |
| Driver port | none | `LYNKEUS_PORT` | `port` | `8123` |
| Headless entry | `--entry` | none | `entry` | `lynkeus.headless.tsx`, or an existing `qa/headless.tsx` or `<cases.dir>/headless.tsx` |
| API variable | `--api-env` | none | `apiEnv` | the one the app's source reads, if any |
| Lint baseline | `--baseline` | none | `lintBaseline` | none |

## A full example

```json title="lynkeus.config.json"
{
  "entry": "lynkeus.headless.tsx",
  "apiEnv": "EXPO_PUBLIC_API_URL",
  "apiUrl": "http://127.0.0.1:3000/",
  "port": 8123,
  "device": "iPhone 16",
  "app": "com.example.myapp",
  "attachTimeout": 15000,
  "language": "de",
  "locale": { "languageTag": "de-DE", "country": "DE" },
  "lintBaseline": ".lynkeus/lint.json",
  "lint": {
    "i18nKeyPatterns": ["^[a-z]+(\\.[a-z0-9_]+){2,}$"],
    "minTouchTarget": 44,
    "contrast": { "normal": 4.5, "large": 3, "ignore": ["^watermark$"] }
  },
  "errorCopy": ["Something went wrong", "Try again later"],
  "live": ["^countdown-", "^clock$"],
  "strictMode": false,
  "crawl": {
    "never": ["delete-account", "^Sign out$"],
    "close": ["^close-button$"],
    "back": ["^header-back$"]
  },
  "report": { "project": "shop", "push": { "evidence": true, "ci": true }, "afterPush": "keep" },
  "ci": {
    "backend": { "up": "docker compose up -d", "down": "docker compose down", "ready": "http://127.0.0.1:3000/up" },
    "hosts": { "count": 2 },
    "push": true,
    "run": ["--video"]
  },
  "cases": {
    "dir": "cases",
    "targets": ["headless", "ios"],
    "flows": "flows",
    "start": "Home.Main",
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
      "IdScanner.start": { "result": { "status": "approved" } }
    }
  }
}
```

The values above are examples. `app.unlock` and `IdScanner.start` stand for a macro and a native module of your own.

## Connection and app

| Key | Type | Default | Meaning |
|---|---|---|---|
| `port` | number | `8123` | The port the driver listens on and the app dials. `LYNKEUS_PORT` overrides it. |
| `device` | string | the first booted simulator | The simulator to use, by udid or by name, or an Android emulator by its `adb` serial (`emulator-5554`). A simulator's name matches when it contains the value. |
| `avd` | string | none | The Android emulator, by its AVD name, that [`lynkeus setup`](/reference/cli/#lynkeus-setup) starts when no emulator or phone is up. `setup` starts no emulator the project does not name, and boots a Simulator only when `device` names it. |
| `app` | string | none | The app's bundle id (iOS) or application id (Android), for `launch`, `--launch` and the simulator commands. |
| `attachTimeout` | number (ms) | `15000` | How long a command waits for the app to attach before it gives up. |

When no simulator is booted and no device was asked for, the CLI assumes a headless host will dial in. An app on Android says so when it attaches, and the CLI then looks for its device among what `adb devices` lists.

The token is not a configuration key, because it is a secret and the config file is committed. `lynkeus init` makes one for the project in `.lynkeus/token` and keeps it out of git; `LYNKEUS_TOKEN` in the environment wins over that file. See [Environment variables](/reference/environment-variables/#lynkeus_token).

## Development builds

`build` tells [`lynkeus setup`](/reference/cli/#lynkeus-setup) how to make the app's development build when the default is not the one. The default runs the project's CLI with no scheme or variant (`npx expo run:ios`, `npx react-native run-android`), which fails for an app whose build uses a `Dev` scheme or a `devDebug` variant.

| Key | Type | Meaning |
|---|---|---|
| `build.ios.scheme` | string | The Xcode scheme to build, such as `AppDev`. Passed as `--scheme`. |
| `build.ios.configuration` | string | The build configuration, such as `Debug`. Passed as `--configuration` to Expo and as `--mode` to the React Native CLI. |
| `build.android.variant` | string | The variant, flavor and build type together, such as `devDebug`. Passed as `--variant` to Expo and as `--mode` to the React Native CLI. |
| `build.ios.appId`, `build.android.appId` | string | The bundle id or application id that build installs, when it is not the app's own (a flavor with an `applicationIdSuffix`). `setup` looks for it, launches it and, with the React Native CLI, passes it as `--appId`. |
| `build.android.reverse` | number[] | Ports on this machine the Android app reaches at its own `localhost`, such as `[3000]` for a development backend. `setup` and every attach run `adb reverse tcp:<port> tcp:<port>` for each, as they do for Metro and the driver. The port of `apiUrl` or `ci.backend.ready` is forwarded too when it is on `localhost`. A request wait that fails on Android after the app sent to a `localhost` port nobody forwarded names the port and this key. |
| `build.ios.command`, `build.android.command` | string | The project's own command that builds, installs and opens the app, in place of the ones above. It runs in a shell in the app's folder, with `LYNKEUS_DEVICE_ID` set to the Simulator's udid or the device's `adb` serial that `setup` picked. |
| `build.env` | object | Environment variables for the build and for Metro, as the project's own run script exports them. They also go to every FastSim bundle Lynkeus makes and to the headless host, where they win over the shell's environment, so the backend address the app inlines is the same on every target. A FastSim bundle made with other values is bundled again before a run. |

```json
"build": {
  "ios": { "scheme": "AppDev", "configuration": "Debug" },
  "android": { "variant": "devDebug", "appId": "com.example.app.dev" },
  "env": { "APP_ENV": "development" }
}
```

A change to `build` makes `setup` build again. When a build fails and the app has several shared schemes (`ios/*.xcodeproj` or `*.xcworkspace`, under `xcshareddata/xcschemes`) or product flavors (Gradle's candidates, or `productFlavors` in `android/app/build.gradle`), the answer lists them with the key to set, and the project's scripts that run the build as the alternative.

## LogBox

| Key | Type | Default | Meaning |
|---|---|---|---|
| `logbox` | `"dismiss"` | none | What a run does with React Native's LogBox in a development build. |

Without the key, LogBox in front of the app is named in the failure, the `screen` listing or the crawl problem it causes, together with the error it shows. That error comes from the app, so it is often worth reporting.

With `"logbox": "dismiss"`, the agent closes LogBox every time it comes up while Lynkeus drives the app: `case run`, `smoke`, `crawl`, and `screen`, `press` and the other commands of a session. A relaunched app forgets the setting, so Lynkeus asks for it again each time the app connects. Its notification bar and full-screen inspector never block a press. The errors stay in the report: each one is added to the case's warnings, to the problems of the press that raised it in a crawl, or to the problems of the route smoke had open (errors only; warnings are left out there). Release builds have no LogBox, so the key changes nothing on Lynkeus FastSim or the headless host.

## Headless host

| Key | Type | Default | Meaning |
|---|---|---|---|
| `entry` | string | `lynkeus.headless.tsx`, or an existing `qa/headless.tsx` or `<cases.dir>/headless.tsx` | The headless entry: the file that exports your `App` for `lynkeus headless start`. |
| `apiEnv` | string | detected | The environment variable your app reads its API base from. Lynkeus finds it by reading the app's source; set this only to override that. An app that reads none gets none. |
| `apiUrl` | string | none | The local backend `headless start` gives the app under `apiEnv` when neither the environment nor `build.env` sets that variable. A FastSim bundle Lynkeus makes gets it the same way. Useful when an AI agent starts the host over MCP, since it cannot export a variable. Since 0.4.0. |
| `live` | string[] | none | Regular expressions for the `testID`s of controls whose content changes on its own: a ticking clock, a countdown. Their text stops counting as a commit. Without this, `idle` waits out its whole timeout on every screen that shows one. |
| `strictMode` | boolean | `false` | Keep `React.StrictMode` in the headless host. It is off by default because its double renders inflate every request, commit and millisecond the host measures. |

## Network

| Key | Type | Default | Meaning |
|---|---|---|---|
| `network.allow` | string[] | none | The hosts beyond this machine that Lynkeus FastSim may reach, for an app whose test backend runs elsewhere. |

```json title="lynkeus.config.json"
{
  "apiUrl": "https://api.staging.example.com",
  "network": { "allow": ["api.staging.example.com", "*.cdn.example.com"] }
}
```

Write names only, with no scheme, port or path. `*.` stands for every host under a name, not the name itself. Requests, images and WebSockets to any other host still fail as offline. Name test environments only: cases create users and change data. A FastSim too old to read the list is refused before the run, with the command that updates it. A device and the headless host do not use this key.

## Setup answers

`setup` keeps what a person answered in [`lynkeus setup guide`](/reference/cli/#lynkeus-setup-guide), one option per step, so a teammate or another agent continues from there. The command writes it with `--choose`:

```json title="lynkeus.config.json"
{ "setup": { "backend": "local", "sign-in": "session" } }
```

## Launch

What `lynkeus case run` launches hosts with when its flags do not say. See [Launch facts](/reference/cli/#launch-facts).

| Key | Type | Default | Meaning |
|---|---|---|---|
| `launch.seed` | string or number | none | Makes random values repeat. Same as `--seed`. |
| `launch.locale` | string | none | A language tag such as `fr-FR`. Same as `--locale`. |
| `launch.timeZone` | string | none | An IANA time zone such as `Europe/Madrid`. Same as `--time-zone`. |
| `launch.epoch` | string | none | The instant the app's clock starts at, ISO 8601. Same as `--epoch`. It holds for every case of the run, and the backend keeps its own time: a case that needs another time of day (a service closed at night) sets its own clock in its frontmatter, [`launch: { time: "12:00" }`](/reference/case-format/#a-cases-own-clock), and the other cases keep this one. |

## Language

Lynkeus never reads your copy. It passes these values on, and three things use them: `lynkeus os language` defaults to them, the entry that `headless init` generates mocks this locale, and `lynkeus mcp` reports them so that a model reading the screens knows their language.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `language` | string | none | The language the app speaks, such as `de`. |
| `locale` | object | none | The locale the app is built for. |
| `locale.languageTag` | string | none | A language tag such as `de-DE`. `os language` uses this first, then `language`. |
| `locale.country` | string | none | A country code such as `DE`. |

## Lint

| Key | Type | Default | Meaning |
|---|---|---|---|
| `lintBaseline` | string | none | The baseline file `lynkeus lint` compares against when `--baseline` is not given. A finding matches the baseline by its rule, its `testID` and what it is about, not by its message. A file saved before 0.3.0 still matches on the message until it is saved again with `lint --save`. |
| `lint.i18nKeyPatterns` | string[] | keys shaped like `a.b.c` and like `snake_case_key` | Regular expressions (case-insensitive) for what an untranslated key looks like in your app. An empty array turns the rule off. |
| `lint.minTouchTarget` | number (points) | `44` | The smallest acceptable touch target. |
| `lint.contrast` | `false` or object | on | How text contrast is judged. `false` turns the check off. |
| `lint.contrast.normal` | number | `4.5` | The least contrast ratio for ordinary text. |
| `lint.contrast.large` | number | `3` | The least contrast ratio for large text (18 points, or 14 and bold). |
| `lint.contrast.ignore` | string[] | none | Regular expressions for the `testID`s to leave out of the contrast check. |

The defaults for contrast are the figures of WCAG 2 level AA.

:::note[Since 0.3.0]
`lint.contrast` arrived in version 0.3.0.
:::

## Smoke and crawl

`smoke` and `crawl` open and press things on their own, so they need to be told what your app considers broken and what it considers dangerous. Lynkeus ships no list of its own for either.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `errorCopy` | string[] | none | Regular expressions for the text your app shows when it is broken. `smoke` and `crawl` report a screen that matches. |
| `crawl.never` | string[] | none | Controls the crawl must never press. |
| `crawl.close` | string[] | none | Controls that close an overlay the app raises. Without them, the crawl closes an overlay by tapping its backdrop, then by swiping down. |
| `crawl.back` | string[] | none | Controls that go back. Without them, the crawl takes a small control in the top-left corner for one. |
| `crawl.login` | string or step[] | none | How to sign in: the name of a macro in `cases.macros` (`"app.signIn"`) or a list of steps. The crawl runs it when a press signed out and the way back is behind the sign-in, and first when it starts on the screen the steps wait for (their first `app.wait` or `app.see` of a route). When that first wait is for a control (`#login-button`), the crawl signs in only while the control is on screen, so a crawl that is already signed in never runs it; a route it cannot reach then is reported as a problem like any other. Its steps may call the project's fixtures (`create_user` in the macro), as a case's do: the crawl starts `cases.fixtures` the first time it signs in, and so does `smoke`. |
| `crawl.toggles` | boolean | `false` | Press switches, checkboxes and other toggles too, each flipped back right after. Off, the crawl leaves them alone, because what they change can stay changed on the device, and lists them in its summary. |

The three `crawl` lists are regular expressions matched, without regard to case, against a control's `testID` and its label.

:::caution
`crawl.never` starts empty. A read-only crawl already stops at the first press that makes the app write, but a control that does something irreversible without a request, or one you never want pressed, has to be listed here.
:::

## Reports

| Key | Type | Default | Meaning |
|---|---|---|---|
| `report.project` | string | the app folder's name | The project runs are filed under on the reports service. `--project` overrides it for one command. |
| `report.push.caseRun` | boolean | `false` | Upload every `case run` without `--push`. Without `--out` its folder is kept under `.lynkeus/runs/push/`. `--no-push` skips one run. |
| `report.push.evidence` | boolean | `false` | Upload every `evidence` run. |
| `report.push.ci` | boolean | `false` | Upload what `lynkeus ci` runs. `ci.push`, when set, wins. |
| `report.afterPush` | `"keep"` or `"delete"` | `"keep"` | What happens to the local run folder once `case run --push` or `report push` has uploaded it. `"delete"` removes it, but only when the service took every file; a folder with a film the plan does not keep stays. `lynkeus report prune` deletes old run folders either way. |

## Backend

How to start the backend the app talks to on this machine. Lynkeus knows nothing about your backend, so it only runs the commands you give it, from the project folder.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `backend.up` | string | none | A shell command that starts the backend and returns. A non-zero exit stops the run. |
| `backend.down` | string | none | A shell command that stops it. `lynkeus ci` runs it at the end; `case run` never does, and names it when it started the backend. |
| `backend.ready` | string | none | A URL that answers with a 2xx status once the backend can serve. |
| `backend.timeoutMs` | number (ms) | `300000` | How long to wait for `ready`. |

With `up` and `ready` set, `case run` and `fastsim start` check `ready` first. When it does not answer they run `up`, wait for `ready` and leave the backend up. `--no-backend` skips this. [`lynkeus setup guide`](/reference/cli/#lynkeus-setup-guide) counts a local backend as done only when these two keys are there, so the next person does not need to know how to start it.

## CI

Everything under `ci` configures [`lynkeus ci`](/reference/cli/#lynkeus-ci), which brings the backend and the hosts up around a suite, runs it and tears it all down. Lynkeus knows nothing about your backend, so it only runs the commands you give it.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `ci.backend.up` | string | none | A shell command that starts the backend. A non-zero exit stops the run. Without `ci.backend`, `lynkeus ci` uses [`backend`](#backend); with neither, it assumes the backend is already up. |
| `ci.backend.down` | string | none | A shell command that stops it, run at the end unless `--keep-up`. |
| `ci.backend.ready` | string | none | A URL to poll until it answers with a 2xx status, before the hosts start. |
| `ci.backend.timeoutMs` | number (ms) | `300000` | How long to wait for `ready`. |
| `ci.hosts.count` | number | `2` | How many hosts, and so how many cases run at once. `--jobs` overrides it. |
| `ci.hosts.command` | string | a headless host | The shell command that starts one host. With `cases.targets`, it is used for the FastSim target of its bundle's platform, or for `headless` when it does not start FastSim. `{port}` is replaced by the port it must dial: the first is `LYNKEUS_PORT` or `port` (8123 unless told), the next one more, and so on. |
| `ci.hosts.timeoutMs` | number (ms) | `600000` | How long a host may take to attach, passed to `case run` as `--host-timeout`. A host builds the app first, which is the slow part. |
| `ci.push` | boolean | `report.push.ci` | Upload the run to the report service. Needs a key: `LYNKEUS_REPORTS_KEY` or `.lynkeus/reports.env`. A failed upload is said in the job summary and leaves the exit code to the suite. |
| `ci.run` | string[] | none | More `case run` flags, as on the command line: `["--video", "--once"]`. |

`lynkeus ci` always runs `case run` with `--jobs`, `--ports`, `--host-command`, `--keep-hosts`, `--out` and `--screenshots`; `ci.run` adds to them.

## Cases

Everything under `cases` configures `lynkeus case run`. The file format itself is in the [Case format reference](/reference/case-format/). `lynkeus case init` writes a starting `cases` section.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `cases.dir` | string | `cases` | The folder of case files. `case run` without arguments runs every `.md` file in it and its subfolders, in path order, except `README.md`, `FORMAT.md`, `CATALOG.md` and files that start with a dot. A folder named on the command line stands for the cases under it. |
| `cases.targets` | string[] | none | Where a case must pass for this project: any of `headless`, `fastsim:ios`, `fastsim:android`, `ios` (the app on the iOS Simulator) and `android` (the app on the Android emulator or a phone). `case run --on targets` runs each case there and nowhere else, and a declared target the machine lacks makes that check incomplete. `lynkeus ci` runs the `headless` and FastSim ones. A case's `targets` in its frontmatter replaces this list for that case. `lynkeus init` writes a proposal when the key is missing, and `lynkeus status` shows it. |
| `cases.stepCeilingMs` | number | `180000` | How long a step that names no `timeoutMs` may run before it fails as stuck (the app or its host stopped answering). A step that names one gets it plus 30 seconds. Inside a macro, each of its steps is held to its own. |
| `cases.flows` | string | `flows` | The folder of the flows an `app.run` step names. |
| `cases.fixtures` | object | none | The command that answers fixture steps. Without it, a case can only use `app.*` and `exec` steps. |
| `cases.fixtures.command` | string | required | A shell command. Lynkeus starts it once per run and speaks JSON lines to it: one line in per step, one line out. |
| `cases.fixtures.cwd` | string | `.` | The folder the command starts in, relative to the config file. |
| `cases.fixtures.env` | object of strings | none | Environment variables added to the command's environment. |
| `cases.fixtures.timeoutMs` | number (ms) | `120000` | How long to wait for an answer to one step. |
| `cases.inspect` | string | `inspect` | The fixture that an `assert` step reads the backend through. |
| `cases.refs` | object of strings | none | Which step parameters point at what an earlier step made. See below. |
| `cases.start` | string | none | The route a case begins on, such as the first screen a signed-in person sees. `lynkeus case new` draws its way to the case's screen from here when `--from` is not given. |
| `cases.macros` | object | none | Steps of your own: a name, and the list of steps it stands for. |
| `cases.coverage` | object | none | What `lynkeus case coverage` counts in its figure: `include` and `exclude`. See below. |
| `cases.interruptions` | array | none | What the app may put in the way of any step, and the steps that get past it. |
| `cases.ignoreErrorHosts` | array of strings | none | Hosts (subdomains included) whose failed requests a run does not list among a passing case's new errors, such as a geo-IP lookup or an analytics endpoint. A failure on any other host besides the app's backend (local, or `apiUrl`'s host) counts as new only once two passes in a row met it. |
| `cases.nativeHttp` | object | none | The shape of a native HTTP client's answer, so `app.mock` answers its calls. |
| `cases.nativeMocks` | object | none | What native SDKs answer on a host that cannot run them, and the values of native constants the host does not know. |
| `cases.nativeViews` | object | none | Native views Lynkeus FastSim does not have, drawn as a host component it knows (`"TextInput"`). |
| `cases.stillIgnore` | array of strings | none | Elements that move on their own (`#testId` or text), left out when a host run checks that a step's frame is still. |
| `cases.knownNoise` | array of strings | none | Words or `/regex/` for reasons `why` and failures should leave out, and native values nobody needs answered. |
| `cases.serverEvents` | object | none | A fixture that says what the backend told its own analytics during each step, for reports. |
| `cases.appEvents` | object | none | The service the app's own event list feeds, so a report names it instead of "App". |

### `cases.coverage`

`lynkeus case coverage` gives its figure out of the screens a person can actually reach. A screen nothing opens is left out of it and listed with the evidence: **dead** when no navigation call, deep link, tab or drawer item opens it and no run has ever gone there, **dev-only** when the navigator registers it only in a development build (under `__DEV__`, or a check of the environment such as `ENV !== 'production'`) or only a development-only branch opens it, and **dev-menu** when only an item of React Native's dev menu (`DevSettings.addMenuItem`) does. The JSON output keeps them under `unreachable`.

Nothing leaves the figure silently, and you decide in the end:

```json
{
  "cases": {
    "coverage": {
      "include": ["Promo.Landing"],
      "exclude": { "Legacy.Checkout": "kept only for app versions before 4.0; removed next quarter" }
    }
  }
}
```

- `include` counts routes back that Lynkeus found no way into: one the app opens from a value computed at runtime, such as a push notification's payload or a server answer. When the app navigates to such computed routes, the coverage output says where.
- `exclude` leaves routes out of the figure, each with a reason, and lists them with it. An entry without a reason is still counted, and the output says so.

### `cases.stillIgnore`

After each step on a FastSim host, the run checks that the screen has stopped moving before it keeps the frame. Some screens never stop: a balance that ticks, a pulsing badge, a looping animation. Every step on such a screen is reported as a frame of a moving screen, even though the case is fine.

List those elements in `stillIgnore` and the check leaves them out:

```json
"cases": { "stillIgnore": ["#balance-ticker", "Live"] }
```

An entry that starts with `#` is a `testId`; any other entry is the text the element shows. When the host says the screen is still moving, the run takes two screenshots a moment apart and compares them everywhere except over the listed elements. If nothing else changed, the frame counts as still. If the listed elements cover more than a quarter of the screen, they are not left out, because a check that skips most of the picture proves nothing. Devices and the headless host do not use this setting.

When a step's frame still moves, the warning after the case says where: the run compares two screenshots taken a moment apart, and names each place that changed by the element there and its box in points, `#balance ("$12.30") (x 16, y 120, 200×40 pt)`, with the entry to add here. When the same element moves in five frames of a run or more, `case run` and `evidence` say it once, with how many frames and cases it was moving in and that entry, instead of a warning for each frame (`--verbose`, and `answer.txt` of `evidence`, keep them all). An element with no `testID` whose text changes as it moves cannot be matched by its text; give it a `testID`. When `stillIgnore` is set, the warning also says which entries matched an element on that screen and that the screen moved outside them, or that none matched, so a guess that changed nothing shows as one.

### `cases.knownNoise`

Some reasons come up under every failure of a project and never explain one: a support-chat SDK that calls its own servers, which a FastSim host has no network for; the note that the app depends on a native HTTP client; a native constant the app reads and that no case needs answered. Name them once and they stop leading every answer:

```json
"cases": {
  "knownNoise": [
    "this host has no network: GET /api/v1/apps/",
    "react-native-blob-util",
    "/SCREEN_CORNER_RADIUS$/"
  ]
}
```

Each entry is words the reason holds (letter case aside) or a regular expression between slashes. A reason of `why`, or of a failure in a `case run` answer, that matches one is left out and counted on one line (`· 2 reason(s) cases.knownNoise names left out`); `verbose` shows them all. A native value a run reads and no host answers (`Module.CONSTANT`) that matches one is not listed after the run either. Reports keep every reason.

Without this setting, a reason an earlier answer of the same process (one MCP session, one CLI session) already gave in full comes back on one line after the others. Only what an answer showed counts: a run on a target of `--on`, or the run under `evidence`, whose answers cut each case to one line, does not count as having said it. `why --case` always gives the failing step's own cause and the screen at the failure before its reasons, so it is never only that line: `· said earlier in this session, left out: …`. `verbose` folds them too: it is asked for the whole screen and every request, run after run, and the same reason under every failure buried the one that explained it. The native values list of a run, the line that a host with no network got no answer from another host (`1 request(s) off this machine got no answer, …`) and the run's note about such hosts are likewise said in full once a session, then in one line or not at all. When the app's own backend on this machine answers, a request that a host with no network could not send to another host is said after the other reasons.

### `cases.appEvents`

The app's own event list (its `events` command) does not say which service each event went to, and a report shows
those events as "App". When the app hands every event to one service, name it: `{ "provider": "mixpanel" }`.

### `cases.serverEvents`

What the backend sent to its analytics while a step ran, shown under the step in a report next to what the app sent.
After each app step of a run that keeps evidence, Lynkeus calls the fixture with `{ "since": "<the step's start, ISO>" }`.
The fixture answers `{ "events": [{ "name": "…", "props": { … }, "provider": "…" }] }`; `event` and `payload` are
read as `name` and `props`.

```json
"serverEvents": { "fixture": "backend_events", "provider": "mixpanel" }
```

| Key | Type | Meaning |
| --- | --- | --- |
| `fixture` | string | The fixture command to ask. |
| `provider` | string | The service, when the fixture's events do not name one. Default `backend`. |

A fixture that takes more than 20 seconds to answer is not asked again in that case. The case goes on and warns that its
remaining steps have no backend events.

### `cases.refs`

`refs` maps a parameter name to a field of a fixture's answer. With `"refs": { "user": "user_id" }`:

- A step that says `user: u` reaches the fixture as `user_id`, read from what the step with `as: u` answered.
- A step that names no user gets the `user_id` of the latest answer that had one, whatever the fixture is. The request lists it in `implied`, so the fixture server can tell it from one the step named.
- A step that says `user: false` sends no user at all.

### `cases.macros`

Each key is a step name, and its value is the list of steps the name stands for. Inside a macro, `{{param.x}}` is what the case passed. An entry can be a plain step, or an object with `do` and a condition: `when`, `unless` or `on`. The full rules are under [Macros](/reference/case-format/#macros).

### `cases.interruptions`

Each entry has three keys.

| Key | Type | Meaning |
|---|---|---|
| `see` | string | A target. When it is on screen, the interruption is in the way. |
| `do` | array of steps | The steps that get past it. |
| `unless` | string | Optional. A regular expression (case-insensitive). A step whose own words match it is about the interruption, and is left alone. Its words are its targets, texts and testIDs, not the routes it names (`Profile.ChangePin` in a wait does not match `pin`). |

### `cases.nativeHttp`

An app that sends requests from a native HTTP client (a package such as `react-native-ssl-pinning`, or its own network client) gets its answers as that client builds them, not as a `fetch` response. Lynkeus sees those requests in a development build, and `app.mock` answers them once it knows the shape: each key is the client's native module, each value names the field that holds each part of the answer. A module named here is watched whatever its name, so a client called otherwise than HTTP (`AppTransport`) is seen once it is listed.

```json
"nativeHttp": {
  "NetworkClient": { "status": "code", "ok": "ok", "headers": "headers", "body": "data" },
  "AppTransport": { "status": "statusCode", "body": "body" }
}
```

| Key | Meaning |
|---|---|
| `status` | The field that holds the HTTP status. Required. |
| `body` | The field that holds the body, parsed from JSON when it is JSON. Required. |
| `ok` | A field set to whether the status is below 400. |
| `headers` | The field that holds the mock's headers. |

A mock that matches a client's call with no shape here fails the app's call and the step that ran, and says to set it.

### `cases.nativeMocks`

Each key is `Module.method`: the native module's name as `NativeModules` has it, a dot, and the method. Each value says what the call answers.

| Key | Type | Meaning |
|---|---|---|
| `result` | any | What the call resolves with. |
| `sync` | boolean | Optional, with `result`. The call returns `result` at once instead of resolving a Promise with it. When it is left out, it comes from the module's TurboModule spec: a method declared to return no Promise (`getWindowDimensions: () => WindowDimensions`) returns at once, and `getConstants` always does. On Lynkeus FastSim and the headless host, `result` entries reach the host as it starts, so a call the app makes while it loads is answered too. |
| `screen` | object | A placeholder page shown in place of the SDK's own screen. |
| `screen.title` | string | The page's title. |
| `screen.subtitle` | string | Optional. A second line. |
| `screen.image` | string | Optional. An image URI. |
| `screen.buttons` | object | Buttons, as label to result. Each one can be pressed as `#native-mock-<label>`. |
| `callback` | array | For a method that answers through a callback instead of a Promise: the exact arguments the app's callback gets, such as `[true]`. With `result` alone it gets `(null, result)`, or `(result)` when a failure callback comes right before it. Not with `sync` or `screen`. |
| `restart` | boolean | On Lynkeus FastSim, `true` makes the call restart the app's JavaScript in the same host, keeping its storage, as the app's own restart module does on a device. `result` may go with it, for what the call answers. |

#### An app's own restart module

Some apps restart themselves after a change of language, theme or account, through a native module of their own (`AppRestart.restart()`). FastSim has no such module, so the call goes nowhere and the case waits for a screen that never comes. Map it to a restart:

```json
"nativeMocks": {
  "AppRestart.restart": { "restart": true }
}
```

The app then starts again from its entry with what it saved (storage, MMKV, keychain), and the case goes on with the screen it opens on. FastSim already restarts by itself on React Native's `DevSettings.reload()`, `react-native-restart`'s `RNRestart.restart()` and `expo-updates`' `reloadAsync()`; those need no entry. `restart` is `true` or `false`, its key is `Module.method`, and beside it an entry takes only `result` and `sync`: a constant's keys (`value`, `ios`, `android`, `absent`) or a `screen` stop the run before it starts, naming the entry. The headless host does not restart. When the app calls a method named like a restart (`restart`, `reload`, `relaunch`, `restartApp`) that has no entry, a run on FastSim lists it under `restarts Lynkeus FastSim did not do`, with the entry to add.

The mocks are sent to the app at the start of every case, so one case cannot leak its changes into the next. A step changes them during a case with `app.call: { command: nativeMocks, params: { set: { … } } }`; a value of `null` takes a key's mock away.

Native mocks need a host whose app answers the `nativeMocks` command. Where it does not, they have no effect.

#### Native constants

A key can also name a constant instead of a method: `Module.name`, read as `NativeModules.Module.name`. Lynkeus FastSim and the headless host do not know every value a device gives its apps. A property nothing answers may read as `true` on Lynkeus FastSim and reads as `undefined` on headless, and either can send the app down the wrong path: a tablet layout, a skipped animation. A FastSim kit newer than 2026.12.06 reads an uppercase constant (`BUNDLE_VERSION`) as `undefined` instead; one the app sends on, such as a version in a request header, reaches the backend as `"undefined"`, and the run names the header and the request.

After a run, both hosts say which properties the app read that they could not answer. The summary names them in one line, once even when several targets read the same; `--verbose` lists each one with what it read as and a `nativeMocks` snippet to paste, and `run.json` keeps the list as `nativeValues`. A property that FastSim answered with a function the app then called is a call to native code and is not listed. One the app read and never called is either a constant that read as `true` or a method the app only took a reference to (`setFocusTo: Native.setFocusTo`), which is fine. Lynkeus tells them apart by the module's TurboModule spec, found where codegen finds it (`codegenConfig.jsSrcsDir` in the library's `package.json`): a method there is not listed, and a constant there is listed as one. A property no spec covers is listed as possibly either, and its snippet is meant for a constant only, since a method given a value can no longer be called.

FastSim also answers some constants with a placeholder instead of nothing: expo-application's `applicationId` (`com.example.app`), `applicationName` (`App`), `nativeApplicationVersion` (`1.0.0`) and `nativeBuildVersion` (`1`). No host reports what it guessed, so after a FastSim run of an app that depends on `expo-application`, the summary lists them beside what the app's config says (`app.json`'s name, version and build numbers, the bundle id and package). When the FastSim you run does not apply `nativeMocks` to these values, the summary says which entries had no effect, and that a check of these values passes on a device or headless, not on FastSim.

| Key | Type | Meaning |
|---|---|---|
| `value` | any | What the property reads as, on both platforms. `false` and `null` count as values. |
| `ios`, `android` | any | The value on one platform. It wins over `value` there. |
| `absent` | `true` or a list of platforms | The property does not exist on the platform: it reads as `undefined`. |

```json
"nativeMocks": {
  "RNDeviceInfo.isTablet": { "value": false },
  "RNHaptics.supportedLevels": { "ios": 3, "android": 1 },
  "RNScreenRecord.isCaptured": { "absent": ["android"] }
}
```

Constants are read when the app first touches the module, so the host applies them as it starts: the CLI passes them in the host's environment (`LYNKEUS_NATIVE_VALUES`, JSON), and the app's `installDefaultMocks` reads them under headless. A `set` in the middle of a case changes only what the app has not read yet.

The right value is in the library's native code. Look in `node_modules/<library>` for the iOS (`constantsToExport`, `getConstants`) or Android (`getConstants()` in the Java or Kotlin module) source that defines it, or ask an agent to: the MCP `case_run` answer carries the same list, with the path to look at.

A constant also answers the module's `getConstants()`, as on a device: `"RNDeviceInfo.isTablet": { "value": false }` serves both `NativeModules.RNDeviceInfo.isTablet` and `NativeModules.RNDeviceInfo.getConstants().isTablet`. The headless host does it for every module, over what the module's own `getConstants()` answers when it has one; FastSim does it for a module it has no stand-in for. To give the whole object at once, key it as the call: `"RNDeviceInfo.getConstants": { "value": { "isTablet": false } }` (a `result` works too). Each key of that object is also applied as its own constant, so `NativeModules.RNDeviceInfo.isTablet` reads it too, on any FastSim kit; an entry written for one constant (`"RNDeviceInfo.isTablet"`) wins over the same key in the object. A `getConstants` entry whose `value` or `result` is not an object is refused before the run starts, with the two shapes that work.

Only properties read straight off the module are caught. A value the app gets from `getConstants()` is a plain object: a key missing there reads as `undefined` and is not listed.

#### The in-app browser's sign-in callback

Lynkeus FastSim draws no in-app browser: an `ASWebAuthenticationSession` (a sign-in through expo-web-browser's `openAuthSessionAsync`, react-native-app-auth, react-native-inappbrowser's auth session) has no page to sign in on, so the session needs the URL the provider would have sent the app back to. Give it as a constant keyed by the native class, so every library that opens the session gets it:

```json
"nativeMocks": {
  "ASWebAuthenticationSession.callbackURL": { "value": "myapp://auth?code=test-code" }
}
```

`{ "ios": "…" }` sets it for iOS only. A case then checks that the browser opened where it should with [`app.see: { browser: … }`](/reference/case-format/#appsee), and goes on as the app does once the provider answers. On a device the session is real, and a person or a test account signs in.

### `cases.nativeViews`

Lynkeus FastSim does not have every native view an app may ship. One it lacks draws as an empty box, and typing never reaches it. When such a view is a host component FastSim knows with a feature added (a `TextInput` that also takes pasted images, say), `nativeViews` has FastSim draw and type it as that component:

```json
"cases": {
  "nativeViews": { "RichTextInput": "TextInput" }
}
```

Each key is the view's name as the app's native code registers it; each value is the host component it is drawn as, and the only accepted value is `"TextInput"`. Any other value stops `case run` before it starts a host, naming the ones accepted. When the app mounts a view FastSim lacks that carries a `TextInput`'s props, the host says so, and the run's answer repeats that line with the `nativeViews` entry that fixes it. On a device the view is the real one and this setting is not used.
