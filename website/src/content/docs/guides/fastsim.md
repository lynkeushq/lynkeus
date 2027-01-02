---
title: Run cases on Lynkeus FastSim
description: Run your cases on Lynkeus FastSim, which runs your app without Xcode's simulator or an Android emulator, and much faster.
---

Lynkeus FastSim runs your React Native app without Xcode's simulator or an Android emulator, and much faster than either. Lynkeus drives it exactly as it drives a simulator, so the same cases run on both. Use it when a suite takes too long on a simulator, or when you want many cases side by side.

## Access

Running FastSim on your own machines is not self-serve. Lynkeus enables it for specific organizations on request: write to [admin@lynkeus.io](mailto:admin@lynkeus.io). The headless host and the simulator or emulator cover the same cases without it.

Once your organization has access, FastSim needs to reach lynkeus.io, with either an API key in `LYNKEUS_CLOUD_KEY` or a sign-in saved by [`lynkeus login`](/reference/cli/#lynkeus-login). A script, CI or the MCP server never opens a browser, so give them a key.

FastSim is licensed online and stays connected while it runs: each host gets a grant bound to this machine for one start, and checks in with lynkeus.io when it starts and every few tens of seconds after. If the license is revoked or expires, the key or seat is removed, or the host binary is not one Lynkeus released, the host stops with exit code 5. There is no offline mode.

## Install it

Install it once for each platform you test:

```bash
lynkeus fastsim install --platform ios
lynkeus fastsim install --platform android
```

At a terminal with no key and no saved sign-in, the install opens your browser to sign you in first. It prints the folder it installed into. On Windows, run Lynkeus inside WSL2. Intel Macs are not supported.

## Bundle the app and run cases

The app needs its dependencies installed and the Lynkeus agent mounted, as for a simulator. Then run cases:

```bash
npx lynkeus case run <cases> --on fastsim:ios
```

FastSim runs a bundle of the app, one per platform. The first run makes it in `.lynkeus/fastsim-ios` (or `fastsim-android`) with the `fastsim-bundle` command in the installed folder, which takes a minute or two, and says so. A bundle you made yourself anywhere one level under `.lynkeus` is found too, or pass its folder with `--bundle`. To make one by hand:

```bash
<FastSim folder>/bin/fastsim-bundle . .lynkeus/fastsim-ios ios
```

Start Lynkeus (or the MCP server) in a shell that has the environment your development build uses, such as `EXPO_PUBLIC_` variables, the backend's address and the project's Lynkeus token. They are written into the bundle. A bundle you make by hand needs the variables from `build.env` in `lynkeus.config.json` too; Lynkeus adds them to the bundles it makes.

Lynkeus starts one FastSim host per case, waits for the app to attach and stops the host when the case ends. `--jobs <n>` runs `n` cases side by side. The run's [launch facts](/reference/cli/#launch-facts) (`--seed`, `--locale`, `--time-zone`, `--epoch`) apply on FastSim too, and a case with [a clock of its own](/reference/case-format/#a-cases-own-clock) (`launch: { time: "12:00" }`) gets a host started at that time. No case inherits anything from the one before it: not its storage, its navigation or its module state. A host's log goes to `<bundle folder>/hosts/<port>.err`.

A run never tests old code: when a file the bundle is made from changed after it was made, `case run` bundles it again first and says so. A change to a file no bundle reads, such as `jest.config.js` or a case, does not.

Several runs that start at once (agents working side by side, each with its own `case run`) never bundle the same folder together: two bundlers in one folder clash in Metro's cache there (`ENOTEMPTY … .metro-tmp`) and each takes minutes for the same result. The first run takes a lock beside the folder (`.lynkeus/fastsim-ios.bundling`) while it checks and bundles; the others say that another run is bundling, wait for it and then run on its bundle. A lock left by a run that died is taken over.

The backend address is fixed when the app is bundled, so put it in `lynkeus.config.json` rather than in your shell. Every bundle Lynkeus makes gets `build.env`, the same variables `setup` gives the device build and Metro, and they win over the shell's. `apiUrl` is added under `apiEnv` when neither sets that variable. The headless host gets the same variables. A signed-in case then reaches the backend its fixtures write to, on every target:

```json
"build": { "env": { "API_URL": "http://localhost:3006/api/mobile" } }
```

A bundle made with other values is bundled again before the run. Lynkeus can tell in two ways: the `build-env.json` it keeps beside each bundle it makes, or, for a bundle you made yourself, whether the bundle contains the address `build.env` or `apiUrl` gives.

The bundle is a release bundle, so `__DEV__` is false in it. The agent turns itself on anyway, but app code behind `if (__DEV__)` does not run. Register the app's commands (`reset`, a sign-in shortcut) with `qa.register` outside that check, as the [Agent API](/reference/agent-api/#qa) says.

The same goes for screens and sheets the app shows only in a development build, such as a test sign-in sheet that stands in for a real Google or Apple login. Headless runs the app with `__DEV__` true, so a case that reaches such a sheet passes there and on FastSim waits for a control that is never drawn; the app takes its release path instead (the real sign-in SDK). When a step on FastSim fails at a testID that never appeared, and the app's source draws that testID under a `__DEV__` check (in its own file, or in a file that imports it, directly or through a function of its own), the failure's reasons name the file and line. Keep such a case to headless with `targets: [headless]`, or let the app show the sheet from a setting or an environment value instead of `__DEV__`.

A check such as `(__DEV__ || process.env.TEST_BUILD === '1')` keeps the sheet out of store builds and still lets FastSim show it: the bundler writes environment values into the bundle, so put the value in `build.env` in `lynkeus.config.json` (`"build": { "env": { "TEST_BUILD": "1" } }`). When the check accepts such a value, the failure's reasons say so and give that line, and the next run bundles the app again with it.

## From an AI agent over MCP

The [MCP server](/guides/ai-agents/) has the same steps as tools. `fastsim_install` installs it, and `case_run` with `on` set to `fastsim:ios` or `fastsim:android` runs cases. To look around the app first, the agent calls `fastsim_start` (with `platform`, or a bundle folder, which it makes first when it holds no bundle yet); `screen`, `press` and `type` then drive the app on FastSim, and `fastsim_stop` ends it. Every answer about the app starts with the lane it came from, such as `[FastSim iOS]` or `[iOS Simulator]`.

`fastsim_start` launches the app with the same `launch` values a case run uses (locale, time zone, seed and clock from `lynkeus.config.json`), so the texts you see while exploring are the ones your cases check. Its answer lists the values it applied. If the installed FastSim cannot set the app's language, the answer says so with a `⚠` line and the app shows the host's language instead.

The FastSim software keyboard stays open after typing, as on a phone, and covers what is below the field. When a step fails with `the software keyboard is up`, add `app.call: { command: dismissKeyboard }` before it, or press something outside the field.

## Limits

- JavaScript-only libraries, React Native's core components and the most common native libraries work.
- A native module FastSim does not support reads as absent, as on a phone without it. If your app reads constants from its own native modules while it loads, give them values in [`cases.nativeMocks`](/reference/configuration/).
- Native views such as maps, web views and camera previews take their place and size but show nothing.
- System sheets (React Native's `Share.share`, an iOS action sheet) are not drawn, and the app never hears that one was shared or closed. A press that opens one says so in the run, and a step that fails right after it names the sheet (for a share library such as react-native-share, the native call the app made): check what comes after the sheet on a device, or keep those steps under `on: device`.
- A restart the app asks for through React Native's `DevSettings.reload()`, `react-native-restart` or `expo-updates`' `reloadAsync()` restarts its JavaScript in the same host, keeping storage. One through the app's own native module goes nowhere until you map it: `"AppRestart.restart": { "restart": true }` in [`cases.nativeMocks`](/reference/configuration/#an-apps-own-restart-module).
- The `app.mock` steps a case starts with answer from the app's first request on, also one it sends while it loads, before its agent attaches: Lynkeus hands them to the host as it starts. A mock that comes after another step starts when its step runs.
- react-native-image-picker answers each pick with what the case queued with `app.gallery` (a file, or `cancel: true`); with nothing queued the person cancelled. No picker is drawn.
- FastSim reaches this machine and the hosts you name in [`network.allow`](/reference/configuration/#network), nothing else. Use it for a test backend that runs elsewhere. A call to a third-party service (an auth SDK, analytics, a remote image) gets no answer; a failed case names those hosts in one line and does not count them among its requests.
- A WebSocket the app opens to this machine (Action Cable, Socket.IO, GraphQL subscriptions) connects to its server as on a device. `app.mock` with [`socket`](/reference/case-format/#mocked-answers) holds, drops or changes the messages it brings, but makes none up. Realtime updates reach the app only if the backend sends them, so a screen that waits for a push (a payment confirmed by a provider, an account activated in the background) waits forever when the local backend runs without its realtime server or the provider sandbox never sends the event. Make the backend send it (a fixture that moves the record to the state the event announces, which most backends broadcast), or mock the HTTP request the screen makes when the event comes, or the one it polls as a fallback (`app.mock` with `patch`). One to a third-party realtime service gets no answer, like any other call that leaves the machine.

Test each platform on its own: an iOS run tells you nothing about Android.

## Troubleshooting

**`declared but not startable here: fastsim:android`, though you installed it.** A shell and an MCP server started with different values of `XDG_CACHE_HOME` or `LYNKEUS_FASTSIM_DIR` read different installs. `lynkeus status` and the message name the folder they read: start both with the same values.

**`its app's agent stayed off, as the bundle carries no Lynkeus token`.** The bundle was made without the project's token. Bundle it again with `EXPO_PUBLIC_LYNKEUS_TOKEN="$(cat .lynkeus/token)"` in front of `fastsim-bundle`, or let `case run` bundle it.

**`status` shows FastSim as not yet seen running this app.** `status` marks FastSim ready only once a case has passed on it. Run one case with `case run --on fastsim:ios <case>`. When the app never started, `status` quotes the error from the host's log.

**`the FastSim bundle at ... does not carry API_URL=...` or `... was made with another environment than lynkeus.config.json gives now`.** The bundle was made with another backend address than the config's, so its app would call a database the fixtures never wrote to. Lynkeus bundles it again with `build.env`. When it says `⚠ it still does not carry ...`, the app does not read that variable when it is bundled (it gets the address from native code, for example), and FastSim calls whatever address the app falls back to.

**`the FastSim bundle at ... is older than ...`, followed by a `fastsim-bundle` command.** The app's code changed and Lynkeus could not bundle it again. Run the command it prints, fix what it reports, and run the cases again.

**`Unknown method <name> (this is a release bundle, __DEV__ is false, ...)`.** The app registers that command inside `if (__DEV__)`. Move the `qa.register` call out of the check.

**`[FastSim: X.getConstants() answered nothing …]` … `"main" has not been registered`.** The app read a constant of its native module `X` while it loaded, and FastSim had no value for it. The message names the package and the constants. Give them a value in `cases.nativeMocks`, for example `"DeviceInfo.model": { "value": "Pixel 8" }`, and run again. The FastSim kit 2026.12.06 and older gave those values to `X.model` but not to `X.getConstants()`, so an app that destructures `getConstants()` at import still got nothing, and a stand-in's own constants (a version number, for one) won over yours there. Install a newer kit with `lynkeus fastsim install --platform <ios|android>`.

**`⚠ the host answered nothing for CameraDevices.getConstants(), … (said only in its log)`.** FastSim writes these hints to its own log (`hosts/<port>.err` in the bundle folder), and the app often reads the empty answer much later as an error that names nothing native, such as `Cannot read property 'filter' of undefined`. `case run` reads each case's host log and lists every call there, with how to answer it in `cases.nativeMocks`, the cases that hit it and, for constants, the keys the module's package declares. A failed case and `why` list the ones of that case. Answer each with the value a device gives: an empty list of cameras, for example, is `"CameraDevices.availableCameraDevices": { "value": [] }`.

**`[FastSim: X.load() answered nothing …]`, or `Object is not a function` after you gave `X.load` a value.** `load` is a method, so it needs an answer, not a value: `"X.load": { "result": { "ready": true }, "sync": true }`. Leave out `sync` when the method returns a Promise on a device. A `value` replaces the method with that value, and the app's call then fails. FastSim 2026.12.06 and newer has the answer before the bundle's first module runs, so a config library's `getConfig()` at import gets it.

**`a native value the host does not know reaches what the app sends`, with `X-BundleVersion: undefined (in a request to …)`.** A FastSim kit newer than 2026.12.06 reads an uppercase constant no stand-in knows (`RNDeviceInfo.BUNDLE_VERSION`, say) as `undefined`, and logs each request whose header carries `undefined` or `[native code]`. `case run` lists those headers after the run, under the failed case, and in `why`, with the `nativeMocks` entry that gives the value. A backend that checks such a header (an app version gate) refuses the request, and the case fails far from the cause: give the constant a value a device would.

**A wait or a check that gave up long before its `timeoutMs`.** The app's clock on FastSim runs ahead while it animates or sleeps, and before 0.7.7 the agent measured `timeoutMs` on that clock, so a 15 s wait could end in a few hundred real milliseconds. Waits are held to the wall clock now; when the agent's deadline passes early, Lynkeus asks it again for the time left.

**`nativeMocks not in place when the app read them on Lynkeus FastSim`.** `cases.nativeMocks` sets those constants, yet FastSim did not have them when the app read them. Lynkeus hands every FastSim host the mocks in its environment as the host starts (`case run`, `ci` and `fastsim start` alike), before the bundle's first module runs. A host started some other way does not get them; an older kit may not apply them all. Run the cases through Lynkeus on the latest kit (`lynkeus fastsim install --platform <ios|android>`).

**`A step only the person can do: run lynkeus login in a terminal ...`** (exit code 2). There is no key and no valid sign-in, and nobody at a terminal to sign in. Run `lynkeus login` yourself, or set `LYNKEUS_CLOUD_KEY`.

**The service refuses the key, the sign-in or the organization.** The organization you reached does not have FastSim enabled, or the key was not made for it. The refusal names that organization and the credential that reached it, so check both before anything else:

- A `lynkeus login` sign-in is tied to the one organization you picked in the browser. If you belong to several, the message lists the others that have FastSim: run `lynkeus login` again and pick one of those.
- `LYNKEUS_CLOUD_KEY`, and on lynkeus.io also `LYNKEUS_REPORTS_KEY`, win over your sign-in. A reports key of another organization, set in `mise.local.toml` or your shell, is a common way to end up in the wrong one. The message says so; run the command with that variable unset (`env -u LYNKEUS_REPORTS_KEY lynkeus fastsim install …`), or set `LYNKEUS_CLOUD_KEY` to a key of the right organization made with "May download Lynkeus FastSim".

If none of your organizations has FastSim, write to [admin@lynkeus.io](mailto:admin@lynkeus.io).
