---
title: Troubleshooting
description: Problems by symptom — what you see, why it happens and how to fix it — for the app connection, driving, cases, the headless host and reports.
---

This page is organized by symptom. Find what you are seeing, read why it happens, and apply the fix. Exact error texts are quoted so that you can search the page for them.

Before you read further, use the three tools Lynkeus has for this:

- `lynkeus status` lists what the project has of Lynkeus (the agent, the mount, the token, an attached app, cases) and says what fixes each line that is missing.
- After a failed `press`, `wait`, `type`, `swipe` or `nav`, Lynkeus prints `why:` followed by what it read from the screen, the requests and the trace. Read that first.
- `lynkeus why <target>` asks the same question at any moment. `lynkeus why --route <Route>` asks it about a route you expected.

```bash
lynkeus why '#pay-button'
lynkeus why --route Checkout.Confirm
```

The [last section](#what-why-tells-you) lists every answer `why` can give.

## The app does not attach

### `No app attached on 127.0.0.1:8123 within 15000ms`

**What you see.** Any command that needs the app stops after 15 seconds with:

```text
✗ No app attached on 127.0.0.1:8123 within 15000ms. Is a dev build running with <Lynkeus>?
```

**Why.** The CLI listens, and the app dials in. The app dials `localhost:8123` on iOS and `10.0.2.2:8123` on the Android emulator, every 100 ms for the first 3 seconds and then at growing intervals up to 1.5 seconds. If nothing arrives, the agent in the app is not running, is dialing somewhere else, or is being refused.

**Fix.** Check these in order:

1. **The build is a debug build.** The agent does not run in a release build.
2. **`enabled` is true for this environment.** If you gate it, as in `enabled: enabledByDefault() && config.ENV !== 'prod'`, check what the expression gives in the build you are running. Gating on `__DEV__` alone turns the agent off on Lynkeus FastSim, which runs a release bundle.
3. **The token reached the app.** Look in the app's log for `lynkeus: the app passed a token and it is empty`. If the line is there, the agent is off; see [the next entry](#the-app-logs-lynkeus-the-app-passed-a-token-and-it-is-empty).
4. **The tokens match.** The token the app received when it was bundled must be the one the CLI reads: `LYNKEUS_TOKEN` in the terminal, else the project's `.lynkeus/token`. A mismatch looks like no app at all, with one difference: the error then ends with `An app connected but did not answer: its token is not this one. Start Metro with the LYNKEUS_TOKEN this driver has (.lynkeus/token or the environment), with --reset-cache.`
5. **The app runs on a simulator, an emulator or an Android phone over USB.** An iPhone is not supported: the CLI looks for a booted simulator, or a device `adb devices` lists. For a phone, `adb` must be on your `PATH`, because the CLI runs `adb reverse` to give it the driver's port.
6. **The ports match.** If you set `LYNKEUS_PORT` or `port` in `lynkeus.config.json`, the app's `port` option must be the same number.
7. **The app was rebuilt after you added the package.** The native module is compiled into the app.
8. **The app is running.** `--launch --app <bundleId>` relaunches it before attaching.

If the app is only slow to start, give it longer with `--attach-timeout <ms>`, or `attachTimeout` in `lynkeus.config.json`.

### The app logs `lynkeus: the app passed a token and it is empty`

**What you see.** The CLI reports that no app attached. The app's log, where its `console.warn` output goes, has this line:

```text
lynkeus: the app passed a token and it is empty, so the agent stays off. React Native gives the app no environment: add 'lynkeus-agent/babel' to the plugins in babel.config.js and start Metro with LYNKEUS_TOKEN set (after a change, with --reset-cache). In Expo, name the variable EXPO_PUBLIC_LYNKEUS_TOKEN.
```

**Why.** The entry file passes `token: process.env.LYNKEUS_TOKEN` and nothing put a value there. React Native gives the app no environment, so that expression is `undefined` inside a bundle unless something writes the value in. An app that asks for a token and does not get one keeps the agent off, rather than serve whoever connects.

**Fix.** In a React Native CLI app:

1. Add `'lynkeus-agent/babel'` to the plugins in `babel.config.js`. `npx lynkeus init` does it for you, and makes the project's token in `.lynkeus/token`, which the plugin reads when `LYNKEUS_TOKEN` is not set.
2. If you set `LYNKEUS_TOKEN` yourself, start Metro from a shell where it has the value the CLI reads.
3. Start Metro once with `--reset-cache`. Metro keeps what it has transformed, so without this it goes on serving the entry file as it was when the token was empty.

Run `npx lynkeus status`: it says which of these is missing.

In an Expo app the plugin is not needed. Name the variable `EXPO_PUBLIC_LYNKEUS_TOKEN` and read that name in the entry file. `lynkeus init` writes it to `.env.local`; restart the development server so that it reads the file.

The plugin writes the token into a development bundle only, never a release one.

:::note[Since 0.3.0]
Before 0.3.0 an empty token did not turn the agent off: it served any driver, with or without a token. If an app that attached before the update stopped attaching after it, this is the reason.
:::

### The app attaches in a React Native app but not in Expo

**Why.** Two things are specific to Expo:

- The agent has native code, so it does not work in Expo Go. It needs a development build: `npx expo prebuild`, then `npx expo run:ios` or `npx expo run:android`.
- Expo only inlines environment variables that start with `EXPO_PUBLIC_`. An app that reads `process.env.LYNKEUS_TOKEN` gets `undefined`, and with an empty token the agent stays off.

**Fix.** Run a development build, and read the token from `EXPO_PUBLIC_LYNKEUS_TOKEN` in the app. `lynkeus init` writes it to `.env.local` with the project's token, which is the one the CLI reads. If you set `LYNKEUS_TOKEN` yourself, give both the same value. See [Expo](/platforms/expo/).

### `Port 8123 is already taken`

**What you see.**

```text
✗ Port 8123 is already taken: another Lynkeus run is probably still driving the app there. Stop it, or use another port (LYNKEUS_PORT, --ports).
```

or, from `case run`:

```text
port 8123 is held by another lynkeus case run (pid 4242), which is probably still going: stop it, or give this run other --ports
```

or, from `case run` with `--host-command`, when a port in `--ports` already has a listener:

```text
port 8123 is already in use by another process (a `lynkeus mcp` server or another run's driver?): this run's hosts would dial it. Stop that process, or give this run other --ports
```

**Why.** Only one driver can listen on a port. A `lynkeus session`, a `lynkeus mcp` server or another run is still holding it. Sharing a port would hand the app to whichever driver it dials next, and two runs' steps would mix.

**Fix.** Stop the other process. To run two at once on purpose, give each pair its own port: set `LYNKEUS_PORT` for the driver and for the headless host, and the `port` option of an app on a simulator. `lynkeus ci` needs neither: it passes over a port that is taken and says which ones its hosts use instead.

`lynkeus status` names the process that holds the port, from `lsof` and `ps`, and when it is Lynkeus, its release and the project it serves:

```text
✗ port 8123 is taken by pid 13646 (npm exec lynkeus@0.7.6 mcp): Lynkeus 0.7.6 for another project, /Users/me/old-app. It cannot drive this project's app (each project has its own token) and keeps this driver from listening: stop it (`kill 13646`), or give this project another port (LYNKEUS_PORT, for the app and its driver alike)
```

A server left by another project cannot drive your app. Each project has its own `.lynkeus/token`, and the app and the driver each prove theirs to the other before anything is served. A driver with another token drops the app as soon as it proves its token, and the app drops a driver whose proof is wrong. Your app keeps dialing until the port is free. It logs one warning: `lynkeus: the driver at ws://localhost:8123 does not hold this app's token…`.

### An app dialed in with another project's token

**What you see.** `status` says `✗ an app is attached (port 8123): one dialed in with another project's token and was refused`. Other commands end with `An app (Other App on ios) dialed in 3 times with another token and was refused…`, naming the app as it names itself. It does not keep this project's app out: once this project's build dials in, it attaches.

**Why.** An app reached this driver and proved a token that is not this project's. Either it is another project's development build, or its bundle was made before this project's token changed.

**Fix.** Open this project's development build. If it is already open, restart Metro with `--reset-cache` so the bundle gets the token in `.lynkeus/token`.

### `No booted simulator matching "…"`

**Why.** You asked for a simulator with `--device`, `LYNKEUS_DEVICE` or `device` in `lynkeus.config.json`, and no booted simulator has that udid or a name that contains it.

**Fix.** Boot it, or correct the name.

### A warning that the app and the CLI are different versions

**What you see.**

```text
⚠️  The app runs lynkeus-agent 0.2.0, this CLI is Lynkeus 0.4.0: they can misread each other without an error. Install lynkeus-agent@0.3.0 in the app and rebuild it (or run the Lynkeus CLI of the agent's version).
```

**Why.** The agent in the app and the CLI are from different releases. They may still talk, and one may misread the other without any error, such as typing into nothing.

**Fix.** Install the same version of `lynkeus-agent` and `lynkeus`, and rebuild the app.

### `Lynkeus native module unavailable`

**What you see.**

```text
Lynkeus native module unavailable: debug builds only, and the app must be rebuilt after adding the package
```

**Why.** The JavaScript side of the agent is running, but the native side that synthesizes touches is not in this binary. Either the build is a release build, or the app was not rebuilt after `lynkeus-agent` was added.

**Fix.** Rebuild a debug build. On iOS, run `pod install` first. On Android the same condition reads `Lynkeus is only available in debuggable builds`.

### The app's native build fails after adding the agent

**What you see.** On Android, `Execution failed for task ':lynkeus-agent:compileDebugKotlin'`, after an error in `LynkeusModule.kt` such as `Function invocation 'getCurrentActivity()' expected`. On iOS, `Unable to load contents of file list: '…/Pods-<App>-frameworks-Debug-input-files.xcfilelist'`, or an error in the `LynkeusAgent` pod.

**Why.** `lynkeus-agent` is a native module, so it compiles inside your app against your React Native. A React Native release can change an API the agent calls; 0.88 did, and agents before 0.7.7 do not compile with it. Each release of the agent is compiled against React Native 0.76 and the newest release before it ships, and again every week. On iOS, the file-list error means the Pods were never installed or are older than the `Podfile`.

**Fix.** Read the first error in the build log, not the last line.

- Android: update `lynkeus-agent` and `lynkeus` together to the newest release, run `cd android && ./gradlew clean`, and build again.
- iOS: run `cd ios && bundle exec pod install` (or `pod install` without Bundler), and build again.
- React Native older than 0.76, or with the New Architecture turned off, is not supported.

If the newest agent still fails, open an issue with that first error and the output of `npx react-native --version`. Patching the agent locally (for example with `patch-package`) gets a build through, but drop the patch once a release has the fix.

### `init` could not install `lynkeus-agent`: the versions are quarantined

**What you see.** `could not install lynkeus-agent with \`yarn add lynkeus-agent@…\`: … are quarantined; the project's package manager holds back releases newer than its minimum age`.

**Why.** The project tells its package manager to skip releases younger than some age (Yarn's `npmMinimalAgeGate`, pnpm's and Bun's `minimumReleaseAge`, npm's `min-release-age`), and the Lynkeus release you run is younger. A pre-release always is.

**Fix.** The line names the exception that package manager takes. For Yarn, add `npmPreapprovedPackages: ["lynkeus-agent", "lynkeus-headless"]` to `.yarnrc.yml`, or install once past the gate with `YARN_NPM_MINIMAL_AGE_GATE=0 yarn add lynkeus-agent@<version>`. Then run `lynkeus init` again: the agent is not mounted until it is installed. Or use a Lynkeus release older than the gate, the CLI and the agent at the same version. `headless init` meets the same gate for `lynkeus-headless`.

### Request checks and mocks see nothing in an app with a native HTTP client

**What you see.** `app.see { request: … }` fails with `not requested since the step before began`, `why` says no request was seen, and `status` names a native HTTP client the app depends on.

**Why.** Some apps send their requests from native code, through a native HTTP client package (`react-native-ssl-pinning`, an app's own network client), not through `fetch` or `XMLHttpRequest`, which is where Lynkeus watches. In a development build, `lynkeus-agent` 0.7.7 and later also watches native HTTP clients: a module whose name says HTTP (`NetworkClient`, `ApiClient`, `NitroFetch` and the like) or that `cases.nativeHttp` names, and only its calls that send a request (a verb, an upload, a download), name a URL and return a Promise; a client's setup calls and its WebSocket module are left alone. Those requests are listed as any other, marked with the module method that sent them (`via ApiClient.get`). No other native module is touched.

**Fix.** Update `lynkeus-agent` and rebuild the app. For `app.mock` to answer a native client's requests, give the shape of its answer in [`cases.nativeHttp`](/reference/configuration/#casesnativehttp); a mock that matches a client with no shape fails the step and says so.

## Driving the app

### A press does nothing

**Why.** The element is on the listing but a finger cannot act on it. Read the screen and look at its state:

```bash
lynkeus screen
```

| You see | Meaning | Fix |
|---|---|---|
| `~covered` | A touch at its center would land on something else. | Close what is over it, or press what covers it. If every control reads `~covered` on Android, see the next entry. |
| `~system` | Words of a system alert or a native sheet in front of the app, not of the app. | Press its button by its text. See [A system alert or prompt is in front of the app](#a-system-alert-or-prompt-is-in-front-of-the-app). |
| `!disabled` | The control will not answer a touch. | A form is not valid yet, or a request it depends on is still in flight. Wait for it. |
| `3 hidden: 3 behind-overlay` in the header | The element is mounted but belongs to a screen the app is not showing. | Close what is open, or target something inside it. `lynkeus screen --all` lists the hidden elements. |

`lynkeus press <target> --js` presses through the React handler instead of the OS. If that works where a normal press does not, something is over the element. It is a useful comparison, not a fix.

### A target on another page of a pager or carousel cannot be reached

**What you see.** `Timed out waiting for {"testId":"…"}: it is on another page of a pager (tabs or a carousel swiped sideways a page at a time), and turning the pager 2 pages towards it did not bring it; open that page first: press its tab, or drag across the pager itself (app.swipe: { from: "340,212", to: "60,212" }) once per page`.

**Why.** The element is mounted on a page of a horizontal pager (`pagingEnabled`, a `ViewPager`) that is off to the side. On FastSim and devices, `app.press` and `app.wait { scroll: true }` handle that themselves: they scroll this page through first, then drag across the pager a page at a time towards the target (up to 10 pages) and press it once it is in the window. The message means the drags did not bring it: the pager does not turn under a drag (its own gesture is disabled, a page only changes from a button), or it ended before the target's page. An `app.swipe` with a `target` or a `direction` starts on that target or in the middle of the screen, which may be another scroll view (the screen's own, a tab bar's pager) and leave the screen.

**Fix.** With tabs above the pager, or a next button, press it. Otherwise drag across the pager's own frame with the coordinates the message gives, once per page, then press:

```yaml
- app.swipe: { from: "340,212", to: "60,212" }
- app.press: "#card-offers-slide"
```

The coordinates are the pager's middle row, from near one edge to near the other. They hold for the screen size the run used; `lynkeus screen` shows the pager's frame on another.

### A system alert or prompt is in front of the app

**What you see.** The header ends in `+system`, and a line starting with `!` says that a view the app did not draw is in front of it. A press of a control under it fails with `… is under a view the app did not draw`, instead of tapping the app behind the alert.

**Why.** Something outside the app's React tree is showing: an alert from `Alert.alert`, a native SDK's sheet, a permission prompt, or iOS's "Save Password?" after a login form with a password field leaves the screen. Lynkeus reads what that view says when it runs in the app's process and lists it with `~system`.

**Fix.**

- When its words are listed, press its button by its text, as a person would: `lynkeus press "Not Now"`. To get past it in any step of any case, add it to [`cases.interruptions`](/reference/configuration/#casesinterruptions): `see` its text, `do` the press.
- When the line says another process draws it (iOS draws "Save Password?" that way), nothing from inside the app can read or tap it. Relaunch the app, or answer it on the device. To keep a suite from meeting it, sign in through an app command (`qa.register`) rather than through the form.
- iOS raises that sheet a moment after the form goes away, so it can appear inside the next case, after its own `reset` or sign-out. When a case has not yet pressed, typed or swiped and a step lands under a view another process draws, Lynkeus relaunches the app, runs the steps before it again (app commands, mocks, waits), runs the step again, and warns that it did. A save-password prompt whose words are listed is answered "Not Now". Each happens at most once per case, on a Simulator or device; after the case has touched the app, the step fails as before, since a relaunch would lose where it was.
- A permission prompt the OS shows at launch, such as iOS's or Android's notifications request, leaves the app inactive, and its buttons are in no tree Lynkeus reads: `press "Don't Allow"` answers `No element matches`, now with this explanation. On Android the prompt is an activity of its own, so the app reads as gone to the background instead; a case that fails under it says an Android permission prompt was in front. When something else is in front on Android, the failure names the focused window (`in front: com.android.settings/…`), and when the step kept no screenshot it attaches a picture of the device, saved under `.lynkeus/runs/away/`. Answer it before the case: `lynkeus os permissions grant notifications` on Android (the grant lasts until the app is reinstalled or its data cleared), `grant camera`, `photos`, `location` and the like on both. The iOS Simulator cannot answer the notifications prompt beforehand; answer it once, and it is kept until the app is erased. With [AXe](https://github.com/cameroncooke/AXe) installed (`brew install cameroncooke/axe/axe`), `press "Allow"` answers it on the Simulator: Lynkeus runs your `axe` for a press by text that failed on an OS prompt, and for nothing else. Without it, answer the prompt in the Simulator by hand. When the app asks at launch and a fresh install meets it every time, have the app skip asking in a QA build: a command it registers (`qa.register`) or a debug flag it reads, so cases never meet the prompt.
- On a development build with expo-dev-client, the same line on the first launch is usually Expo's dev-menu onboarding sheet ("This is the developer menu… Continue"), drawn natively outside React. `lynkeus setup` marks it seen after a fresh build and launches the app once more without it; otherwise `lynkeus status` marks it seen on every booted Simulator and emulator, and the next launch of the app does not show it.

React Native's own development banner ("Refreshing...", "Loading from Metro..."), which a development build or the Expo dev client shows at the top while Metro sends new code, is not a system view: Lynkeus knows its window by the class that handles its touches and leaves it out, and `idle`, and so each frame of a run, waits until it has gone. An app built with an older `lynkeus-agent` still lists it as `+system` until it is rebuilt.

### A press sent the app to the background

**What you see.** `press` answers `! the app went to the background: it opened https://…, and the browser is in front`, or `screen` starts with that line.

**Why.** The control opened a link or another app. What the agent lists then is the app's own tree, not what is on screen.

**Fix.** If the case meant it, bring the app back with `lynkeus os appstate active` and go on. If it did not, the control is not the one the case wanted.

In a run, the case that leaves the app in the background is the one whose failure says so: `this case left the app in the background: a press opened https://…`. The next case does not inherit it. Before a case starts on a simulator, emulator or phone, Lynkeus brings the app back to the front the way it launches it (`simctl launch`, the launcher intent), so the app keeps its state, and relaunches it only if it does not come back. That needs the app's id: `app` in `lynkeus.config.json` or `--app`. A `crawl` does the same after each such press, and lists the press as one that left the app.

### A press lands but opens nothing on a screen that just appeared

**What you see.** Right after a screen appears, a press answers as if it worked, but nothing opens, and the next step fails. The step's error ends with `the control moved while it was pressed (from x,y to x,y): content above it was still loading`.

**Why.** Content above the control was still arriving (a banner, an image, a list that loads after the screen) and pushed it down while the finger came down. The tap landed where the control used to be. On a device, a press already waits up to a second for a screen that is still committing to stop moving. A layout that shifts later than that, or one that never goes quiet, can still move a control under the finger.

**Fix.** Put `app.idle` before the press in the case (`- app.idle: { quiet: 500 }` for content that arrives in stages), or wait for what pushes the control (`app.wait` for the banner). Avoid a fixed sleep.

### An in-app browser is in front of the app

**What you see.** After a press that opens a link inside the app (a "How it works" page, the terms), every press fails with `is under a view the app did not draw`, and `screen` starts with `! a view the app did not draw is in front of it`.

**Why.** An in-app browser (`SFSafariViewController` on iOS, a Custom Tab on Android) or a native SDK's screen sits over the app, and the app is still in the foreground. Lynkeus can neither read that view nor press its close button.

**Fix.** In a case, don't press the control that opens it, or relaunch the app after it (`app.relaunch`). A `crawl` handles it on its own: it lists the press as one that left the app, relaunches the app to close the view, and goes on from where it was.

### React Native's LogBox covers the app

**What you see.** In a development build, a step or `press` fails and its error ends with `React Native's LogBox is up (its full-screen inspector covers the app) with an error: "…"`, or `screen` starts with that line. With the notification bar, the line says it covers the bottom of the app instead.

**Why.** The app logged an error (`console.error`), threw one during render, or hit an uncaught exception, and LogBox put it on screen. The bar sits over tab bars and bottom buttons; the inspector takes the whole screen in a window of its own. The quoted text is the app's own error, and often a real bug worth reporting.

**Fix.** Fix the error if you can. To keep LogBox out of runs anyway, set `"logbox": "dismiss"` in `lynkeus.config.json`: the agent closes LogBox each time it comes up, and every error it showed is still listed in the case's warnings and in the crawl's problems. There is no need for `LogBox.ignoreAllLogs` in an app command. Release builds have no LogBox.

### On Android, every control reads `~covered`

**What you see.** In a development build on Android, `lynkeus screen` marks every control `~covered`, and a case waits out its deadline before each press.

**Why.** React Native lays an invisible debugging overlay over every development build. An older native module counted any visible view over a control as covering it, the overlay included. The current one asks React Native what a touch would stop at, so a control is covered only by something that would take the touch.

**Fix.** Update `lynkeus-agent` to 0.3.0 or newer and rebuild the app. The fix is in the native module, so a Metro reload is not enough.

### An input's value reads empty after typing

**What you see.** `lynkeus type` succeeds and the text is visible in the app, but the listing shows `value=""`, or still shows the field's `defaultValue`. An `app.see` on the field's text fails.

**Why.** An input's value is what its native field holds. An app built before `lynkeus-agent` 0.3.0 has a native module that cannot answer that question, so the agent reads React's props instead, as it used to. A field the app does not control, one with no `value` prop, has nothing in its props after typing, and one with a `defaultValue` goes on reading as that.

**Fix.** Rebuild the app after updating `lynkeus-agent`. Updating the package and reloading Metro is not enough: the native module has to be compiled in.

### On Android, a press lands above its target

**Why.** In an app that draws under the status bar, an older native module placed elements a status bar's height too high.

**Fix.** Update `lynkeus-agent` and rebuild the app. The fix is in the native module, so a Metro reload is not enough.

### `the app is gone (crashed or closed)` right after a relaunch or a reload

**Why.** The app's connection closed and it has not dialed back in. An app that just left gets 10 seconds; after a relaunch Lynkeus made (`app.relaunch`, the relaunch before a case, bringing the app back), the commands that follow wait up to 60 seconds. Past those 10 seconds, Lynkeus asks the Simulator or emulator whether the app's process still runs: if it does, the app is loading or reloading its JavaScript (a Fast Refresh, a development build fetching its bundle from Metro), and the command waits for it, up to 60 seconds from when it left. Only an app whose process is gone fails as gone.

**Fix.** When it says `the app is still running but its JavaScript has not attached again`, look at Metro and at the app: a bundle still building, a red screen, or a reload of a bundle without the agent. When it says the app is gone, the app crashed or was closed: open it again, or `lynkeus launch`.

### `No element matches …`

**Why.** Nothing on screen answers the target. The most common causes are a `testID` that changed, a screen that has not arrived yet, and an element below the fold.

**Fix.** Run `lynkeus screen` to see what is there. Wait for the element with `lynkeus wait <target>`, or scroll to it with `lynkeus wait <target> --scroll`.

A press matches its target exactly as `wait` and `find` do, so when a press refuses what a wait just found, the message says why after a colon:

- `: one is in the tree but not presented (a11y)`: an element answers the target but is hidden (behind a drawer, a sheet or a screen the app is not showing).
- `: it was on screen 120 ms before, and left while the press waited for it to hold still`: the list it is in kept coasting, or a view animated away. On a device, the press first scrolls back to it once; the message means it did not come back. A `wait --scroll` returns only once the list it scrolled has stopped, so this is rare after one.

### A text target does not match

**Why.** A text target matches a control (button or input) by its exact label first, then by substring. A paragraph matches only by its exact text, so a word inside running copy is never a target. The text may also differ from what you wrote by wording, by an accent or by case.

A text that looks like something else is read as that. `12` is an index, and to `wait` and `see` a capitalized word is a route.

**Fix.** `lynkeus why 'Log in'` says whether a text close to yours is on screen. After a case fails at an `app.see` of a text, the run's `why` does it for you: `"Checkout" is not on screen; "Go to checkout" is (the text may have changed)`. When the app folder has uncommitted changes, a second line names the file and line that took the old text out and the line that replaced it, which is usually the translation or the copy someone just edited. Put a text that could be mistaken in quotes of its own, inside the shell's: `lynkeus press '"12"'`. Since 0.3.0 the quotes mean "this is a text"; before, they stayed in the text and matched nothing. Prefer a `testID` for anything a test presses.

### A wait times out on a screen that is clearly there

**What you see.**

```text
✗ Timed out waiting for Settings.Main  (on Settings.Profile)
```

**Why.** One of three things:

- The route has another name. Route names come from the navigation adapter, not from your file names.
- The app has no navigation adapter. Without one there are no routes at all, only elements.
- You meant a text, and Lynkeus read a route. A word that starts with a capital letter, such as `Continue`, is read as a route name by `wait` and `see`.

**Fix.** `lynkeus screen` prints the real route on its first line. If it prints no route, mount the agent with `auto()` or pass `navigation` to `<Lynkeus>`. To wait for a control, use its `testID`, or quote its text so that it cannot be a route: `lynkeus wait '"Continue"'`, or `app.wait: '"Continue"'` in a case.

### `lynkeus idle` never settles

**Why.** A screen that keeps rendering (a countdown, a ticking clock, a spinner) never goes quiet. `idle` reports that with `idle: false`. It is information about the screen, not a failure.

**Fix.** List the `testID`s of such controls under `live` in `lynkeus.config.json`. Their text then stops counting as a render on the headless host.

### No keyboard on the simulator while typing

**Why.** `type` taps the field first, so the field is focused the way a person focuses it and the system keyboard comes up. When it does not, the simulator is taking keys from the Mac's keyboard instead.

**Fix.** In the Simulator menu, turn off I/O → Keyboard → Connect Hardware Keyboard. Or run:

```bash
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
```

### Everything is slow

**Why.** There are two usual causes, and they need different fixes.

- **One process per step.** A command on its own pays for a process and a connection, about 1.5 seconds. The same step in a session costs about 50 ms.
- **The backend.** If a test waits seconds after login, the time is your backend answering, not the agent.

**Fix.** For the first, keep one connection open with `lynkeus session`, or run cases with `lynkeus case run`. For the second, `lynkeus requests` shows how long each request took.

### `press timed out after 20000ms and 10000ms more: …`

**Why.** The app did not answer within the call's timeout, nor in the grace after it. Lynkeus waits that extra half of the timeout, up to 10 s, when the app may still be working on the call. The end of the message tells the two cases apart:

- **`nothing came from the app meanwhile, not even its heartbeat`**: its JavaScript thread was blocked the whole time. Usually a long render on a loaded machine: many hosts at once, or a slow backend whose data all arrives together.
- **`the app's JavaScript was free the whole time (its heartbeats came)`**: the command itself was still waiting for the screen to settle, a request or the host.

Either way the command may have done its work: a press may have landed and changed the screen.

**Fix.** Look at the screen the next step finds before blaming the press. When it happens under `--jobs`, run fewer hosts at once: a development backend often keeps up with about two apps. When the command was waiting, `lynkeus requests` shows which request was slow.

### In an Expo app, the tabs are not listed and cannot be pressed

**Why.** The native tab bar of the newest Expo template is drawn by the system, not by React Native. The agent reads React's tree, so those tabs are not elements.

**Fix.** Move between tabs with `lynkeus nav <route>`.

### An overlay the app raises takes over the screen

**Why.** A lock screen, a "rate us" sheet, a forced-update wall. Lynkeus has no idea what yours looks like, on purpose.

**Fix.** Describe it once, in the place that fits:

- In cases, add it to `cases.interruptions` in `lynkeus.config.json`. See [Interruptions](/reference/case-format/#interruptions).
- For `smoke` and `crawl`, pass `--overlay-when '#key-1' --overlay-flow flows/keypad.json`.
- By hand, compose it from commands: `lynkeus wait '#key-1'`, `lynkeus press '#key-1'`, `lynkeus wait '#key-1' --gone`.

### A changed text still passes, or the old one still shows

**What you see.** You changed a string (a translation, a config value), and the case that checks the old text still passes. `case run` starts with `⚠ build/i18n/en.json is older than src/i18n/en.json, and differs from it`.

**Why.** The app reads a copy of that file that a script generates, often at `postinstall`, into a folder git ignores. Until the script runs again, the app shows what the copy says. Lynkeus compares each such copy the app's JavaScript can read with the one tracked file whose path ends like it, and names the ones older than their source and different from it.

**Fix.** Run the script that makes the copy (the project's `postinstall`, or the one it calls), reload the app, and run the case again.

## The map

### `No graph at … : run lynkeus map build`

**Why.** `map show`, `map paths`, `map plan` and the commands built on them read `.lynkeus/graph.json`, and it does not exist yet.

**Fix.** Run `lynkeus map build` in the app's folder.

### `map plan` has no directions

**Why.** The static graph only knows the navigations it can read from source. It knows nothing about sheets and dialogs, which exist only while the app runs.

**Fix.** Run `lynkeus crawl` from the starting screen to add observed edges, then ask again. `lynkeus map paths <Route>` shows what Lynkeus currently knows about the destination.

### `map changes` reports nothing

**Why.** It compares what `lynkeus screen --record` (or `LYNKEUS_RECORD_SCREENS=1`) kept under `.lynkeus/screens/`. Without recorded screens there is nothing to compare.

**Fix.** Record screens first, then run it again after the app has changed.

## Cases

### `no cases under cases`

**Why.** `case run` without files looks in `cases.dir`, which defaults to `cases`, and found no `.md` file there.

**Fix.** `lynkeus case init` writes an example. If your cases live elsewhere, set `cases.dir`, or pass the files.

### `… is not a step`

**What you see.**

```text
app.logn is not a step: Lynkeus has no command logn, and the project declares no macro for it
```

or

```text
give_points is not a step Lynkeus has, and the project declares no fixtures (cases.fixtures in lynkeus.config.json)
```

**Why.** The first is an `app.` step that names neither a Lynkeus command nor a macro: usually a typo, or a macro missing from `cases.macros`. The second is a fixture step in a project that has no fixtures command.

**Fix.** Correct the name, or declare the macro or the fixtures command. `lynkeus case run --dry-run` checks every step of every case without running anything.

### `<case>: no fixture <name>`

**What you see.** Nothing runs, and the output lists the missing fixtures and then `the fixtures command answers: …`.

**Why.** Before the first case, Lynkeus asks your fixtures command what it answers. A case that names a fixture missing from that list is refused before anything runs, instead of failing halfway with the backend already changed.

**Fix.** Add the fixture to your server, or correct its name in the case.

### `the fixtures server cannot serve: …`

**Why.** Your fixtures command is running but said it cannot work, such as when its database is down. Every case would fail at its first fixture, so none starts.

**Fix.** Fix what the message names, then run again.

### `the fixtures command did not answer within 120000 ms` or `the fixtures command ended`

**Why.** A fixture took longer than the timeout, or the fixtures process exited. When it exited, the message ends with the last lines it wrote to stderr.

**Fix.** For a slow fixture, raise `cases.fixtures.timeoutMs`. For a process that ended, run the command from `cases.fixtures.command` by hand and read its error. Make sure it writes exactly one JSON line per line it reads.

### ``no alias 'u'`` or `{{u.user_id}} is empty`

**Why.** A reference names an alias no earlier step created, or a path the answer does not have.

**Fix.** Add `as: u` to the step that creates the thing. For an empty path, check what the fixture actually answers.

### A case reports `NOT ON THIS HOST`

**What you see.** A step is marked 🚫 with `this host has no <command>`, and the summary says `2 cannot run on this host`.

**Why.** The step needs something this host cannot do: a command only the headless host has (`app.network`, `app.clock`, `app.scan`) on a simulator or an emulator, or a command the app does not register in this build. That says nothing about the app, so the case is not failed and the run still exits with 0.

**Fix.** Nothing is broken. Run the case where the host can do it, or keep the step to that host with `on:`. See [Conditions with `on:`](/reference/case-format/#conditions-with-on).

### A case passes on retry

**What you see.** `⚠ passed on retry` next to the case.

**Why.** The case failed, ran once more, and passed. That is a flaky test, or a flaky app.

**Fix.** `lynkeus case run --once` turns the second chance off while you investigate. See [Flaky tests](/guides/flaky-tests/).

### `--screenshots and --video keep what they take in the run directory: add --out <dir>`

**Why.** `--screenshots`, `--video` and `--push` all work on a run directory.

**Fix.** Add `--out <dir>`.

### `--video kept no film`

**What you see.** The run ends with `⚠ --video kept no film: the app’s host does not film and neither xcrun simctl io recordVideo (a Simulator) nor adb shell screenrecord (an emulator or phone) gave one. Headless keeps nothing.`

**Why.** A host that films offers a `record` command, which it names in `hello`. Lynkeus FastSim does. On a Simulator the case is filmed with `xcrun simctl io <udid> recordVideo`, and on an emulator or Android phone with `adb shell screenrecord`, pulled at the end of the case. The headless host draws nothing, and a run that starts its own hosts (`--host`, `--host-command`) never films whatever Simulator happens to be booted.

**Fix.** Nothing failed. Check that `xcrun` or `adb` is on your `PATH` and that the Simulator or emulator is the one the app is attached to. `screenrecord` stops by itself after 3 minutes, so a longer case is filmed in 3-minute segments that are joined with `ffmpeg` (copied, not encoded again) when it is on your `PATH`; without it the case keeps `video.mp4` and its later segments beside it (`video.2.mp4`, …) and says so in its warnings. A film that still has no index (`no index (moov)`) means `screenrecord` did not finish within 10 s of being told to stop. The Simulator writes a frame only when the screen changes, so a film ends at the last change.

### A case fails and its evidence shows `(mocked)` on a request

**Why.** A step of the case (`app.mock`) answered that request, or lost its answer. The reasons a failed case prints read only what the server answered, so a 500 the case made is not reported as a backend error.

**Fix.** Look at the mock the case set: a rule with `status: 500` or `lost: true` is the cause. `lynkeus mock --list` shows the rules in force, and `lynkeus requests` marks the answered requests `(mocked)`.

### A long run: where is it?

**What you see.** A run of hundreds of cases says nothing for minutes, because it does not run in a terminal (CI, a script) or the line scrolled away.

**Fix.** `lynkeus case status [dir]` says how many cases are done, what each job runs and in which section, and the time left, from any terminal and after the run ends. A run whose process is gone without finishing says `stopped`. The events are in `progress.ndjson` in the `--out` directory (`.lynkeus/last-run.progress.ndjson` without one), and `--progress json` prints them on stdout. A terminal also keeps a status line under the output, unless `--progress none` or `CI` is set. See [Progress](/reference/cli/#progress).

### A case that changes a global setting breaks the cases beside it

**Why.** Cases run side by side with `--jobs` share one backend. A case that changes what every case sees, such as a global feature flag or a setting for all users, changes what the others see while they run: a sign-in that should have been refused is let in.

**Fix.** Give the case `exclusive: true` in its frontmatter. It then waits for the cases in flight to end, and no other case starts until it has ended.

### `--jobs and --host-command need a driver port per job`

**Why.** Each job drives its own host, and each host dials its own port. `--ports` named fewer ports than `--jobs` asks for, or one that is not a number.

**Fix.** Leave `--ports` out and Lynkeus picks free ports past the one an attached app dials, or pass one port per job: `--jobs 2 --ports 8124,8125`.

## The headless host

### `lynkeus headless needs a token`

**What you see.**

```text
lynkeus headless needs a token (`lynkeus init` makes one in .lynkeus/token, or set LYNKEUS_TOKEN): a hosted app talks to a real backend, and without one any local process could drive it.
```

**Why.** A hosted app talks to a real backend. Without a token, any local process could drive it, so `headless start` refuses to run.

**Fix.** Run `lynkeus headless init` or `lynkeus init`, which make the project's token in `.lynkeus/token`. In CI, where that file does not exist, set `LYNKEUS_TOKEN` for the host and for the driver, to the same value.

### `No … in …` (the headless entry is missing)

**Why.** The host needs an entry file that exports your `App`. Without `entry` or `--entry`, Lynkeus uses `lynkeus.headless.tsx` at the app's root. An entry an earlier version wrote, `qa/headless.tsx` or `<cases.dir>/headless.tsx`, is still found and used.

**Fix.** `lynkeus headless init` writes one. If yours lives elsewhere, pass `--entry` or set `entry` in `lynkeus.config.json`.

### The app never leaves the splash screen

**Why.** Usually one of two things:

- A native module that nothing provides. Lynkeus answers it empty, and each run and `lynkeus headless doctor` list it.
- Node resolving `localhost` to IPv6 while your backend listens on IPv4 only.

A request to a third-party host (an auth provider loading its settings, an analytics SDK) is refused by the network fence. It fails as a request with no network does on a device, a `TypeError` that starts `Network request failed`, so an SDK that handles being offline goes on. The host log names each refused host once.

**Fix.** Run `lynkeus headless doctor` to list the native modules that still need a mock, and mock them in your entry (`--fix` writes stubs). Use `127.0.0.1` instead of `localhost` in the API address.

### An "update required" gate on headless alone, with `nativeMocks` set

**What you see.** The same case passes on Lynkeus FastSim, but on the headless host the app shows a forced-update sheet and the backend answered `417` or `426`.

**Why.** The app's jest setup answers the module first with a unit-test mock: a file in the `__mocks__` folder beside `node_modules` (jest uses it for that package without any `jest.mock`), or a `moduleNameMapper` entry that sends the app's own wrapper of a native module to a mock file. Such a mock never reads the native module, so the version `nativeMocks` sets never reaches the app.

**Fix.** Nothing, in most projects. When `nativeMocks` sets a module that such a mock hides, the host now takes the package mock back and runs the app's own wrapper in place of the mapped mock, and it says so as it starts. `lynkeus headless doctor` lists them under `nativeMocks the app's unit-test mocks answer first`. A line marked ⚠ means the host could not find the wrapper: mock that module in the headless entry with the same values.

When a run on FastSim or headless stops on a `417` or `426`, its failure names the values the app likely sends as its version, which ones the host guessed (no value, or a stand-in's `9.9.9`), and the `nativeMocks` entry that sets them.

### The host crashed with a jest error

**What you see.** A long jest stack, and at its end a block that starts with `lynkeus: what this looks like`.

**Why and fix.** Lynkeus recognizes the usual errors and prints the cause and the fix. For an error you have from elsewhere, paste its first line:

```bash
lynkeus headless doctor --explain "ReferenceError: structuredClone is not defined"
```

The errors it recognizes:

| The error contains | Cause | Fix |
|---|---|---|
| `TurboModuleRegistry.getEnforcing(...): 'X' could not be found` | The native module `X` does not exist under jest. | Mock the package that owns it in the headless entry with `jest.mock`. `lynkeus headless doctor` lists where it is referenced. |
| `"X" was not found in the UIManager` | The native view `X` has no jest counterpart. | Mock the library that renders it with a plain `View`. |
| `Cannot find module 'X' from 'Y'` | `Y` imports `X`, which jest cannot resolve. | If `X` is a path alias, add it to jest's `moduleNameMapper`. If it is an optional native package, mock it in the entry. |
| `lynkeus headless only drives a local backend; API_URL is "…"` | An entry written by an older Lynkeus checks the API variable and it does not point at a local backend. | Export it as `http://127.0.0.1:<port>/` before `headless start`, or run `headless init --force` for an entry without the check (the network fence keeps the app off non-local hosts anyway). If the app inlines the environment at build time, clear jest's transform cache too. |
| `X.y is not a function` | Usually a mock that does not implement a method the app calls. | Extend the mock for `X` with `y`. The defaults can be overridden per key with `installDefaultMocks({ overrides })`. |
| `Cannot read properties of undefined (reading 'x')` | Something the app expected to exist is undefined. | Look one frame up the stack for the module: a mock that returns `{}` instead of the shape the app reads, or a store that was not initialized because a service failed earlier. |
| `Jest did not exit one second after the test run has completed` | The host finished but something kept the event loop alive. | Harmless for a host that is meant to stay up. Otherwise, look for an open socket or timer from a mock. |
| `ECONNREFUSED <ip>:<port>` | Nothing is listening there. | Start the backend, or the Lynkeus driver if this is the agent's connection, and check the port the entry dials. |
| `Unexpected token 'export'`, `Cannot use import statement` or `Test environment jest-environment-… cannot be found` | jest is not transforming a dependency that ships ES modules. | Add the package to the allow-list in `transformIgnorePatterns` in the app's jest configuration, the same way `react-native` is listed. `lynkeus-agent` and `lynkeus-headless` need `lynkeus-[^/]+` there. |
| `ReferenceError: X is not defined` | `X` is a global the runtime does not provide under jest. | Define it in the entry before requiring the app (`globalThis.X = …`), or mock the module that expects it. |

### `the host did not come up within 180 s`

**Why.** `case run --host` starts the headless host and waits for it. The host did not get as far as waiting for a driver. The message ends with the host's last lines.

**Fix.** Run `lynkeus headless start` on its own and read what it prints.

### Every case after one fails with `No app attached`

**Why.** The host died during that case, usually out of memory (node stops at about 4 GB), or its app stopped answering. Unless the run starts the host itself, nothing starts it again, so each case after it finds no app.

**Fix.** Run with `--host` (one host) or `--host-command` with `--keep-hosts` (one per job, as `lynkeus ci` does): the run starts the host again before the next case, and the case that lost it fails with its reasons saying how the host ended, with its last words and the path of its log (`during this case the host exited (…)`). A host started again writes a log of its own, so the one that died keeps what explains it. To avoid the failure instead of recovering from it, the run reads the host's heap before each case and starts it again past `--host-heap` percent of its limit (60 by default); lower it for a leaky app. When you start the hosts yourself, restart one when `lynkeus call memory` reports a heap near `heapLimitMb`. See [Hosts that die](/reference/cli/#hosts-that-die).

### An environment variable change has no effect

**Why.** If your babel configuration inlines environment variables, jest's transform cache keeps the first value it saw.

**Fix.** Remove the cache directory your jest configuration points at, then start the host again.

### The screen goes empty and has no route

**Why.** A component threw while rendering and took the tree with it, or the host broke a render loop: a component whose effect and store feed each other. `lynkeus why` names which, and for a crash it prints the error.

**Fix.** Fix the component. To continue meanwhile, reset the app with `lynkeus call reset`.

### The host's memory grows over a long run

**Why.** Node's heap grows by a few dozen megabytes per full app reset. The host clears what the jest mocks record about their calls every 10 seconds, which was most of the growth; what is left grows slowly.

**Fix.** `case run --host` starts the host again before a case when its heap is past `--host-heap` percent of its limit (60 by default). A runner of your own should restart the host when `lynkeus call memory` reports too much: it reads the heap after a collection and says where the heap stops (`heapLimitMb`). `case run --host-command` starts a fresh host for every case.

### Requests are refused by the host

**Why.** With `network: 'real'`, the headless host only lets the app reach the hosts in `networkHosts`, which defaults to loopback. Anything else is refused at once. This is what keeps an automated test from reaching production by accident.

**Fix.** If the screen needs that host, add it to `networkHosts` in your entry, or answer the request with `lynkeus mock`.

## Reports

### `set LYNKEUS_REPORTS_KEY to an API key of your organization`

**Why.** `case run --push` and the `lynkeus report` commands need your organization's API key, and it is not set.

**Fix.** Create a key at lynkeus.io, under **API keys**, and export it as `LYNKEUS_REPORTS_KEY`. `LYNKEUS_REPORTS_URL` is needed only for a service other than `https://lynkeus.io`. `case run --push` checks for them before it runs anything, so a missing key does not surface only after every case has run.

### `not kept on this plan: …`

**Why.** The run was uploaded, but some files were left out: the organization's plan does not keep films.

**Fix.** Nothing failed. The report has frames and no film. `lynkeus report plan` shows what your plan keeps.

### `the report was not uploaded: …`

**Why.** The run finished, but the upload failed. The cases still ran, and the exit code reflects the cases, not the upload.

**Fix.** The run directory is intact. Upload it again with `lynkeus report push <dir>`.

## Signing in to lynkeus.io

### `your sign-in could not be renewed; run lynkeus login again: invalid_grant: …`

**Why.** Each renewal of the sign-in that `lynkeus login` saved gets a new refresh token from lynkeus.io, and the old one stops working. When the old one is presented again, the service takes it as stolen and ends the whole sign-in. That happens when two copies of `credentials.json` hold the same token: you copied the file into another folder, or ran lynkeus with another `XDG_CONFIG_HOME`. Whichever copy renews second ends the sign-in for both. Processes that share one file are safe: lynkeus takes `credentials.json.lock` beside it while it renews, so an MCP server and a terminal on the same machine renew once between them.

**Fix.** Run `lynkeus login` again, then keep a single `credentials.json`: give every process the same `XDG_CONFIG_HOME` (or none) instead of copying the file. For CI, containers and other automation, set `LYNKEUS_CLOUD_KEY` to an API key instead of a copied sign-in.

### `another lynkeus process holds …/credentials.json.lock`

**Why.** Another lynkeus process was renewing the sign-in and did not finish within 45 seconds. A lock whose process has exited on this machine, or older than 30 seconds, is taken over by itself.

**Fix.** Try again. If no lynkeus is running, delete that `.lock` file.

## What `why` tells you

`lynkeus why` reads the screen, the last requests and the trace, and reports every rule that matches. The rules about the backend (every request 401, 403, a 5xx, 429) read only what the server answered: a request that a mock answered or lost (`(mocked)` in `lynkeus requests`) is the case's own doing and is left out. Each line starts with one of these.

| It says | Meaning | What to do |
|---|---|---|
| `the screen is empty and has no route` | A component threw while rendering and took the tree with it. When the host recorded the error, it is printed. | Reset the app and fix the render error. |
| `every request answered 401` | The session is gone: a logout, a reset, or a key revoked elsewhere. | Log in again. |
| `the backend refuses … with 403` | An account state or a permission, not the screen. | Check what the test expects of this user. |
| `the backend answered 5xx on …` | A server error, not the app. | Reproduce it with `curl` before touching the test. |
| `a request answered 429` | The backend is rate limiting this client. | Space the runs out, or raise the limit locally. |
| `the host broke a render loop` | A component whose effect and store feed each other. The screen is dead until a reset. | Fix the loop. |
| `… is in the tree but not presented` | Something hides the target: a screen the app is not showing, a closed drawer, a sheet over it. The step's own note says `found, hidden (a11y)`. | Open what holds it (the drawer, the tab), or close what is over it. |
| `… is on the screen but covered` | A sheet or an overlay is over it. | Close it, or press what covers it. |
| `… is on the screen but disabled` | A form is not valid yet, or a request it depends on is in flight. | Wait for what it depends on. |
| `"…" is not on screen; "…" is (the text may have changed)` | A wording, accent or case difference, or the copy changed. A second line names the uncommitted change that took the text out, when there is one. | Correct the text, or use a `testID`. |
| `"…" is not on screen, and no file of the app's source holds it: the text was likely renamed` | The text is too far from anything on screen to read as a typo, and no tracked file of the app has it (translations included): it was renamed, or it comes from the backend. The line names the texts that stand where it may have been. An error the app logged in the background is then listed after it, as likely noise, not as the cause. | Check the case's text against the app's copy. |
| `"…" is not on screen, but others of its kind are (…)` | Items like the one sought are on screen (product cards, list rows): the data came and is shown, and the case points at another item than the one there. Said before anything the app logged, and instead of blaming the body. | Check which item the case picks: `nth`, `within`, a filter, the order. |
| `… is not on screen; nearest there: …` | Nothing closer explains a missing target of a press, wait, type or see, so the controls sharing words or letters with it are named; with none like it, the screen's first controls (`its controls are: …`). | Update the step to the control it means. |
| `"…" is not on screen; file:line changed it in the working tree` | An uncommitted change took the text out, and nothing close to it is on screen. | Check the change, then update the case or the app. |
| `the list shows N near matches and yours is not among them` | The data has accumulated look-alikes and the list is capped. | Search by something unique, or reset the data. |
| `the app was on X and moved to Y` | Something navigated after the step: a redirect, a gate, a modal. | Read the order in `lynkeus trace`. |
| `N request(s) still in flight when the command gave up` | The screen had not finished loading. | Use a longer timeout, or wait for the request it needs. |
| `no request left the app while this ran` | Nothing was fetched. | Check that the user is logged in and that the app talks to the backend it should. |
| `N request(s) were refused by the host` | The headless host blocked hosts outside `networkHosts`. | Allow the host, or mock it. |
| `this host has no network: … never left it` | A FastSim host reaches only this machine (`localhost`, `127.0.0.1`, `10.0.2.2`). A request to any other server never leaves it; the app sees `network error or aborted`, and the host log marks it `(offline)`. | Mock the request in the case: `app.mock: { route: "GET /v1/feed", body: {...} }`. |
| `the last command that failed was …` | Nothing else explains it; this is the last error the app recorded. | Start from that error. |
| `nothing in the evidence explains it` | The screen, requests and trace look ordinary. | Read `lynkeus screen` and `lynkeus trace --last 20` yourself. |
