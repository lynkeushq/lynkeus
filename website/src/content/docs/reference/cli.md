---
title: CLI reference
description: Every Lynkeus command, argument and flag, with its default and what it does.
---

This page lists every command of the `lynkeus` CLI, in the groups the CLI itself uses: Drive, os, map, Runs and headless. Use it to look up a flag or copy an invocation. For how the commands fit together, start with [Driving the app](/guides/driving-the-app/) and [Writing cases](/guides/writing-cases/).

The CLI prints the same information: `lynkeus help` lists the commands, `lynkeus help <command>` prints one, and `lynkeus help --markdown` prints the whole reference.

## Conventions

### How to read a signature

`<name>` is a required argument, `[name]` is optional, and `…` means the argument repeats. A flag with a value is written `--flag <value>`; a flag without one is a switch.

- A value can follow the flag or be joined to it: `--timeout 5000` and `--timeout=5000` are the same.
- A switch never takes the next word as its value. `--no-<flag>` turns a switch off.
- A flag described as repeatable collects every value: `--var a=1 --var b=2`.
- Everything after a bare `--` is passed through untouched (only `headless start` uses it, for jest).

### Targets

Every command that touches or looks for an element takes a **target**: the way you name one element on screen.

| Spelling | Matches |
|---|---|
| `#next-button` | The element with that `testID`. |
| `Continue` or `Log in` | Any other text. A control (button or input) matches by exact label, then by substring. A paragraph matches only by its exact text. |
| `12` | The element at that index in the last `lynkeus screen` listing. |
| `100,200` | A point, in window points. |
| `#row[2]` or `Continue[2]` | The third match of a `testID` or a text (counted from 0). The same as `--nth 2`. |
| `"Next"` or `"12"`, in quotes of its own | The text between the quotes, and only ever a text: never a route, an index or a `testID`. |

A covered element is matched only when nothing reachable matches. When two elements tie, the later one wins, because it draws on top.

Your shell removes one pair of quotes before Lynkeus sees the argument. Quote a label with spaces so that it arrives as one argument, and quote targets that start with `#`, since `#` starts a comment in most shells.

```bash
lynkeus press '#next-button'
lynkeus press 'Log in'
```

Quotes that reach Lynkeus mean something. A target that arrives inside quotes of its own, single or double, is the text between them and nothing else. Write them inside the shell's quotes:

```bash
lynkeus wait '"Next"'     # the element that says Next, not a route called Next
lynkeus press '"12"'      # the control labeled 12, not the element at index 12
```

:::note[Since 0.3.0]
Before 0.3.0 quotes that reached Lynkeus stayed in the text, so `press '"Next"'` looked for a label with the quotes in it and found nothing.
:::

Where a command accepts a route or a target (`wait`, `see`, `why`), a word that looks like a route name is read as a route: words that start with a capital letter, joined by dots, such as `Settings.Main` or `Home`. A route that does not start with a capital, as expo-router's do, is written with the `route:` prefix: `route:index` (since 0.3.0).

In a case step, an explicit `target:` key always names an element: `app.wait: { target: TextField, scroll: true }` waits for the text `TextField` unless the app has a route of that name. The app has it when the route graph declares it, when a run, `screen` or `crawl` saw it, or when it is the route on screen (or a navigator above it) as the step begins. A route by another name in the graph, not shown yet, is still read as a text: write `route:Home.Main` to always mean the route. A bare scalar (`app.wait: TextField`) is still a route.

:::caution
This rule also catches a one-word label that starts with a capital letter. `lynkeus wait Continue` waits for a route named `Continue`, not for a button. Wait for such a control by its `testID`, or quote the text: `lynkeus wait '"Continue"'`.
:::

### Exit codes

| Code | Meaning |
|---|---|
| `0` | The command did what it was asked. |
| `1` | It failed: an element was not found, an assertion did not hold, a case failed. |
| `2` | It was called wrongly: an unknown command or flag, a missing argument, a missing prerequisite such as `--out`. |
| `130` | `case run` was interrupted (Ctrl-C or SIGTERM). |

A failed `press`, `wait`, `type`, `swipe`, `see` or `nav` prints the error and then `why:` with what Lynkeus read from the screen, the requests and the trace. See [Troubleshooting](/troubleshooting/).

## Drive

Commands that act on the app that is running, through the agent inside it. They need the app running with the agent mounted, except `init` and `status`, which read the project's files.

### `lynkeus screen`

```bash
lynkeus screen [--tree] [--record] [--all] [--frames] [--verbose]
```

Prints the route, the path and every element on screen. One line per element: index, kind, `#testId`, label, value and state (`~disabled`, `~covered`, `~inert`). Elements the platform is not presenting are left out and counted in the header.

| Flag | Meaning |
|---|---|
| `--tree` | Print the screen as nested lines with no geometry. This is the form to diff. |
| `--record` | Keep the structure under `.lynkeus/screens/` and report what changed since the last read. `LYNKEUS_RECORD_SCREENS=1` does the same. |
| `--all` | Also list the elements that are not presented. |
| `--frames` | Add the center of each element, in points. |
| `--verbose` | Add the commit count and the cost of the read to the header. |

### `lynkeus press`

```bash
lynkeus press <target> [--in <target>] [--nth <n>] [--hold <ms>] [--js] [--settle]
```

Puts a finger on an element.

The press first waits for the target to hold still. On a device, if the screen is still committing (a banner, an image or a list arriving above the target and pushing it down), it also waits up to a second for the layout to stop moving and measures the target again, so the finger goes where the control ends up. If the control still moves out from under the finger during the tap, the answer says so: `the control moved while it was pressed (from x,y to x,y)`. The press may then have opened nothing, or something else. Run `idle` before pressing, or `app.idle` before the step in a case.

Right after a swipe, on a device, the press also waits for the scroll to stop coasting: a tap on a scroll still decelerating only stops it, and iOS never delivers it as a tap.

A target something covers (`~covered` in `screen`) gets 3 s for the cover to go, such as a sheet still closing. If it is still covered after that, the press fails and names what covers it, because the tap would reach that instead and nothing you meant would be pressed. Close it first, or pass `--covered` to tap there anyway. The keyboard is the exception: the press closes it before tapping.

| Argument | Meaning |
|---|---|
| `target` | What to press. See [Targets](#targets). |

| Flag | Meaning |
|---|---|
| `--in <target>` | Among several matches, take the one nearest this target (a `#testId` or a text). |
| `--nth <n>` | Take the nth match, counted from 0. |
| `--hold <ms>` | Keep the finger down this long. About 600 is a long press. |
| `--js` | Call the element's `onPress` directly instead of synthesizing a touch. |
| `--covered` | Tap the target where it is even though something covers it. The tap reaches what covers it. |
| `--settle` | Wait for the app to stop committing and for nothing on screen to move, then print it. |

```bash
lynkeus press '#like-message-button' --in 'hi from Ana'
```

### `lynkeus type`

```bash
lynkeus type <text> [target] [--in <target>] [--nth <n>] [--paste] [--submit] [--clear]
```

Types into the focused input. With a target, taps it first.

| Argument | Meaning |
|---|---|
| `text` | What to type. |
| `target` | Optional. The field to tap before typing. |

| Flag | Meaning |
|---|---|
| `--in <target>` | Among several matches, take the one nearest this target. |
| `--nth <n>` | Take the nth match, counted from 0. |
| `--paste` | Insert the whole text at once instead of key by key. |
| `--submit` | Press the return key afterwards (fires `onSubmitEditing`). |
| `--clear` | Clear the field first. |

```bash
lynkeus type "1155550123" '#phone-input' --clear --submit
```

### `lynkeus swipe`

```bash
lynkeus swipe [direction] [target] [--distance <pt>] [--from <x,y|target>] [--to <x,y|target>] [--duration <ms>]
```

Drags a finger. On a target, it drives that element's own gesture (a slider, a sheet).

On a target the finger lands just inside the edge the drag moves away from (a slider dragged right, at its left end) and travels 60% of the screen, or `--distance`, without leaving the window. `--from` and `--to` place both ends by hand, each one a point or a target, which stands for its center.

| Argument | Meaning |
|---|---|
| `direction` | Optional. `up`, `down`, `left` or `right`. Omit it when you give `--from` and `--to`. |
| `target` | Optional. The element to swipe on. |

| Flag | Meaning |
|---|---|
| `--distance <pt>` | How far to drag from a target, in points. 60% of the screen in that direction unless told. |
| `--from <x,y\|target>` | Where the finger lands. |
| `--to <x,y\|target>` | Where it lifts. |
| `--duration <ms>` | How long the drag takes. 250 unless told. |

```bash
lynkeus swipe up
lynkeus swipe right '#volume-slider' --distance 120
lynkeus swipe --from 40,400 --to 340,400
lynkeus swipe --from '#card-0' --to '#card-2'
```

### `lynkeus back`

```bash
lynkeus back
```

Goes back as a person does. An open drawer closes first: a React Navigation drawer navigator's; a `react-native-drawer-layout` `Drawer` an app renders itself, told open by its own props (`open`, `onClose`, `renderDrawerContent`) and closed through its `onClose`, since its overlay changes on the UI thread where the tree does not see it; or a control labeled "Close drawer" or "Close menu". An open menu, sheet or modal closes first too, by a tap beside it. The route stays and the answer says what closed. With nothing open, it pops the current route.

### `lynkeus nav`

```bash
lynkeus nav <route> [params]
```

Jumps straight to a route. This is a teleport, not something a user does: use it to get to where a test starts.

| Argument | Meaning |
|---|---|
| `route` | The route name, such as `Settings.Main`. |
| `params` | Optional. The route's params, as JSON. `{"screen":"Inner"}` opens a nested screen of a navigator route. |

A screen inside a nested navigator can be named on its own. Lynkeus goes through its parent navigators, which it knows from the path a run last saw the screen at or from the route graph. The answer gives the screen it lands on as `route`, and the parents it went through as `via`.

```bash
lynkeus nav Checkout.Confirm '{"id":"abc"}'
```

### `lynkeus wait`

```bash
lynkeus wait [what] [--in <target>] [--nth <n>] [--anyOf <target>]… [--gone] [--scroll] [--enabled] [--timeout <ms>] [--since <seq>]
```

Waits until a route or an element appears (or leaves), until any of several targets appears, or for a number of milliseconds.

| Argument | Meaning |
|---|---|
| `what` | A route (`Settings.Main`, or `route:index` for a lowercase name), a target, or a number of milliseconds such as `800`. A text in quotes of its own (`'"Next"'`) is always a target. Optional when `--anyOf` is given. |

| Flag | Default | Meaning |
|---|---|---|
| `--in <target>` | | Among several matches, take the one nearest this target. |
| `--nth <n>` | | Take the nth match, counted from 0. |
| `--anyOf <target>` | | Accept the first of several targets that is present. Repeat the flag for each one. `--gone` cannot be combined with it, because it is not clear which target should leave. |
| `--gone` | | Wait until it leaves the screen. |
| `--scroll` | | Scroll until the target is in the window. A swipe stays along the target's own column; if it closes a drawer, the wait fails. |
| `--enabled` | | Wait until the target is there and enabled too, such as a form button that waits on its fields. A control is always waited for until it takes touches, as a press needs, with or without this flag: one on a pager page still landing is waited out. |
| `--timeout <ms>` | `10000` | Give up after this long. |
| `--since <seq>` | | A trace mark, taken from `lynkeus trace`. A route the app reached after it counts, even if the app has already left it. |

```bash
lynkeus wait Settings.Main
lynkeus wait '#spinner' --gone
lynkeus wait '#row-25' --scroll
lynkeus wait '"Next"'
lynkeus wait --anyOf '#welcome' --anyOf '"Try again"'
lynkeus wait '#submit' --enabled
```

### `lynkeus screenshot`

```bash
lynkeus screenshot <file>
```

Writes what the screen looks like right now to a PNG file. On a host that draws the app itself (Lynkeus FastSim), the host captures its own frame, and only inside the output folders it allows; the CLI asks for it when the host's `hello` lists `screenshot`. A device, a simulator or an emulator is captured through its operating system. The headless host renders nothing to capture, so there it fails.

| Argument | Meaning |
|---|---|
| `file` | Where to write the PNG. |

### `lynkeus see`

```bash
lynkeus see <what> [--absent] [--within <ms>]
```

Asserts that a route or an element is on screen now. Exits with 1 if it is not.

| Argument | Meaning |
|---|---|
| `what` | A route (`Checkout.Confirm`, or `route:index` for a lowercase name) or a target. A text in quotes of its own (`'"Next"'`) is always a target. |

| Flag | Default | Meaning |
|---|---|---|
| `--absent` | | Assert that it is not there. |
| `--within <ms>` | `0` | Allow it this long to appear. |

### `lynkeus idle`

```bash
lynkeus idle [--quiet <ms>] [--timeout <ms>] [--after <commit>]
```

Waits until the app stops committing: the data has arrived and the animations are done.

A screen that has not started looks exactly like one that has finished, because both are quiet. `--after <commit>` takes the commit count from before the thing you are waiting for, and waits for the app to commit past it first.

| Flag | Default | Meaning |
|---|---|---|
| `--quiet <ms>` | `300` | No commit for this long counts as settled. |
| `--timeout <ms>` | `5000` | Give up after this long. The answer says whether the app settled. |
| `--after <commit>` | | A commit count from before. Quiet only counts once the app has committed past it. |

### `lynkeus requests`

```bash
lynkeus requests [--last <n>]
```

Lists the HTTP requests the app made: method, path, status and duration. A request that a rule answered in place of the server, or lost (see [`lynkeus mock`](#lynkeus-mock)), ends in `(mocked)`, and one whose answer a `--patch` changed ends in `(patched)`. Headers and bodies are kept only while a driver asks for them, as `case run` does for a run that keeps evidence, with secret-looking values hidden.

| Flag | Default | Meaning |
|---|---|---|
| `--last <n>` | `30` | How many requests to list. |

### `lynkeus trace`

```bash
lynkeus trace [--since <seq>] [--last <n>]
```

Lists what happened in the app, in order: routes, requests, store changes, touches and commands. A request that a mock answered or lost ends in `(mocked)`, as in `lynkeus requests`.

A store change names the top-level keys that changed and keeps their values short: an object as its size, a string over 80 characters cut, and a key named like a secret (`token`, `password`, `session` and the like) as `…`. `lynkeus call stores '{"name":"…"}'` returns a store's whole state, with the values of such keys still replaced by `…`.

| Flag | Default | Meaning |
|---|---|---|
| `--since <seq>` | | Only events after this sequence number (taken from an earlier trace). |
| `--last <n>` | `60` | How many events to list. |

### `lynkeus call`

```bash
lynkeus call <command> [params]
```

Runs a command the app registered with `qa.register`. See the [Agent API](/reference/agent-api/).

| Argument | Meaning |
|---|---|
| `command` | The command's name. |
| `params` | Optional. Its params, as JSON. |

```bash
lynkeus call reset
lynkeus call stores '{"name":"session"}'
lynkeus call events '{"clear":true}'
```

### `lynkeus hello`

```bash
lynkeus hello
```

Prints what the app said about itself when it attached: its platform, whether native touches are available, and the commands it registered.

### `lynkeus launch`

```bash
lynkeus launch [bundleId] [--clean]
```

Relaunches the app and waits for the agent.

| Argument | Meaning |
|---|---|
| `bundleId` | Optional. The app to launch. Without it, `--app` or `app` in `lynkeus.config.json`. |

| Flag | Meaning |
|---|---|
| `--clean` | Run the app's `reset` command first, if the app is attached. |

### `lynkeus why`

```bash
lynkeus why [target] [--route <Route>] [--on <lane>] [--case <id>] [--run <run>]
```

Explains why the last thing failed, by reading the screen, the requests and the trace as rules. It runs by itself after a failed `press`, `wait`, `type`, `swipe` or `nav`. Give it what you were looking for to sharpen the answer.

With no target, `why` explains the last failed case of the most recent `case run`, whichever lane it ran on: a FastSim host, the headless host, a Simulator, an emulator or a phone. The answer names the lane (`[FastSim iOS] the last failed case of the last run (sign-in, on FastSim iOS) failed at …`) and gives what the run read at the failure, because a host the run started is gone by then. After a command of your own (`press`, `wait`), `why` is about that command and the attached app again. When the last run failed nothing, it says so instead of explaining an older failure. A target is looked for on a live app; `--on ios` or `android` with the other platform's app attached reads that platform's app, heads the answer with that app's lane rather than the attached one's, and says so when none is attached; with `--on` a host the run has stopped, the answer says so and gives that kept failure.

`--case <id>` explains the last failure of that case, from any run this process has kept (the MCP server keeps them for its life), and `--on` narrows it to a lane. An MCP server is shared by every agent of a session, subagents included, so "the last run" may be another agent's: an agent explaining its own failure passes its case (`case` over MCP). When the case last passed, the answer says so, and points at `--run` for the run where it failed.

`--run <run>` explains a failure of an earlier run, read from what that run wrote: a name under `.lynkeus/runs` or the folder given to `--out`. It takes the run's last failed case, or with `--case` that case's last failed attempt there, and gives what the run kept of it (screen, requests, the app's errors, the reason). It works after the MCP server restarted, and for a run another process started.

When a missing text is an amount (`$500`) and the screen shows another amount in the same currency, `why` names the closest one (`"$500" is not on screen; "$50.00001738" (#balance) is (the amount may have changed)`). A screen that shows such a look-alike got its data, so the app's own errors are not offered as the likelier cause there.

When a text is gone and nothing on screen is close to it (`"Log Out"` became `"Sign Out"`), `why` offers the controls of the same kind that are new on the screen, nearest first to where the old one was when Lynkeus kept its frame (`.lynkeus/screens`): `maybe it is now: "Sign Out" (button, same place)`.

When the control sought is gone and a testID a few letters away from it is on screen (`#activity-button` for `#activities-button`), or its text changed, that leads the answer (`the testID may have been renamed`), ahead of an error the app reported meanwhile: an error unrelated to the step otherwise took the first line.

A failed request explains a missing target only when it is tied to the screen. A request that failed before the app reached the screen (before its last route change, or the press that led there) is named as likely unrelated, so the answer does not blame a call from an earlier screen.

An error the app itself reported comes first: a `console.error` that reads as something thrown (`TypeError`, `Cannot read property`, `is not a function`) or an error event sent to a crash or analytics SDK (`Error: …`, `captureException`). When the app reported one and every failed request is a 4xx, the 4xx responses are listed after it as the backend refusing something, not as the cause, because a screen that throws on its data rarely fails for a refused call.

For the last failed case of a run, the answer starts with what changed in the case since it last passed on this lane, when it changed: the date of that pass, the old and new case version, and each step that was edited, added or removed (`step 4 was app.press: "#next", now app.press: "#continue"`). When the steps read the same, a macro the case calls changed instead. The same lines appear under the failure in `case run`.

| Argument | Meaning |
|---|---|
| `target` | Optional. What was expected: a route or a target. |

| Flag | Meaning |
|---|---|
| `--route <Route>` | The route that was expected. |
| `--case <id>` | Explain the last failure of this case, from any run kept here, instead of the last run's. |
| `--run <run>` | Explain a failure of an earlier run, read from its folder: a name under `.lynkeus/runs`, or a folder. With `--case`, that case's failure in it. |
| `--on <lane>` | The lane to explain: `ios`, `android`, `fastsim:ios`, `fastsim:android` or `headless`. Useful when a run covered several lanes, or two apps share the port. |

```bash
lynkeus why 'Log in'
lynkeus why --on fastsim:android
lynkeus why --route Settings.Main
```

### `lynkeus lint`

```bash
lynkeus lint [--strict] [--no-contrast] [--save <file>] [--baseline <file>]
```

Reads the current screen and reports controls with no label, small touch targets, low-contrast text, text that is an untranslated key, controls a touch cannot reach, elements cut by the window, and duplicate `testID`s. See [Lint and contrast](/guides/lint-and-contrast/).

| Flag | Meaning |
|---|---|
| `--strict` | Exit with 1 on any warning. |
| `--no-contrast` | Skip the contrast check for this run. The check takes a screenshot. |
| `--save <file>` | Keep this screen's findings in a baseline file. |
| `--baseline <file>` | Print only what is new against a baseline file. Without it, `lintBaseline` in `lynkeus.config.json`. |

A finding is known again by its rule, its `testID` and what it is about (the control's label, the text), not by its message. The message carries what was measured, so a target that went from 32 to 30 points is still the finding the baseline has. Since 0.3.0; a baseline saved by an earlier version still matches on its message until you save it again.

:::note[Since 0.3.0]
The contrast check and `--no-contrast` arrived in version 0.3.0.
:::

```bash
lynkeus lint --save .lynkeus/lint/home.json        # on main
lynkeus lint --baseline .lynkeus/lint/home.json    # on the branch
```

### `lynkeus perf`

```bash
lynkeus perf [--since <seq>] [--last <n>]
```

Reports, per screen: the requests made on arrival, the time to quiet, errors, stalls and the slowest call.

| Flag | Meaning |
|---|---|
| `--since <seq>` | Only events after this trace sequence number. |
| `--last <n>` | Only the last n trace events. |

### `lynkeus profile`

```bash
lynkeus profile [action]
```

Reports what React spent rendering, per route, as measured by the Profiler that `auto()` mounts. Recording is off until started, so an app that never asks pays nothing.

| Argument | Meaning |
|---|---|
| `action` | Optional. `start` clears and starts recording. `stop` reports and stops. Omit it to report what was recorded so far. |

### `lynkeus init`

```bash
lynkeus init [--no-install] [--no-skill] [--targets <proposed|list>]
```

Sets Lynkeus up in the app, in a React Native or an Expo app: it installs `lynkeus-agent`, mounts the agent from the app's entry file and makes the project's token. It also tells Metro to leave `.lynkeus/` alone (`resolver.blockList` in `metro.config.js`, which it writes for an Expo app without one): Lynkeus writes there as the app runs, and Metro watching it shows "Refreshing..." over the app. Restart Metro after. Run it from the app's folder. It does not need the app to be running.

| Flag | Meaning |
|---|---|
| `--no-install` | Do not add `lynkeus-agent` to the app. Mount it only. |
| `--no-skill` | Do not install the Lynkeus skill or its subagents. `LYNKEUS_NO_SKILL=1` does the same. |
| `--targets <proposed\|list>` | Write `cases.targets`: the proposed ones, or a list such as `headless,ios`. Without it, `init` only proposes them when none are declared, since where a case must pass is the person's call. |

What it does, in order:

1. **Installs `lynkeus-agent`** when it is not a dependency yet: `npx expo install lynkeus-agent` in an Expo app, otherwise the package manager whose lockfile is in the app's folder or above it (`npm`, `pnpm`, `yarn` or `bun`). When the install fails, it says why and what to run yourself. A pre-release of Lynkeus is always newer than a minimum release age: when Yarn holds this CLI's pre-release back (`npmMinimalAgeGate`), `init` adds `lynkeus-agent` and `lynkeus-headless` to `npmPreapprovedPackages` in `.yarnrc.yml`, keeping the rest of the file, installs again and says so. Only those two packages skip the age gate; commit the file so CI installs them too. With a regular release, and with the other package managers, it names the exception to add instead.
2. **Mounts the agent.** What changes depends on the project:

| Project | What `init` does |
|---|---|
| React Native CLI | Adds the `auto()` call to `index.js`, `index.tsx` or `index.ts`, after the last import, reading the token from `process.env.LYNKEUS_TOKEN`. Adds the `lynkeus-agent/babel` plugin to `babel.config.js` or `babel.config.cjs`, so that the value reaches the bundle. |
| Expo with an entry file | Adds the `auto()` call to that file, reading the token from `process.env.EXPO_PUBLIC_LYNKEUS_TOKEN`. Writes `EXPO_PUBLIC_LYNKEUS_TOKEN` to `.env.local`. No Babel plugin. |
| Expo Router (`"main": "expo-router/entry"`, no entry file) | Writes an `index.js` that mounts the agent and then loads the router, and points `main` in `package.json` at it. Writes the token to `.env.local` as above. No Babel plugin. |

3. **Makes the project's token** in `.lynkeus/token`, kept out of git. The CLI, `lynkeus mcp`, the Babel plugin and the headless host all read that file, so nobody has to set `LYNKEUS_TOKEN`. See [Environment variables](/reference/environment-variables/#lynkeus_token).
4. **Installs the Lynkeus skill** in `.claude/skills/lynkeus` and its Claude Code subagents (`lynkeus-setup`, `lynkeus-runner`) in `.claude/agents`, as [`lynkeus skill install`](#lynkeus-skill-install) does. Commit them with the project.

It prints one line per change. The agent has native code, so afterward build the app again (`npx react-native run-ios`, `npx expo run:ios`) and restart Metro once with `--reset-cache`. An Expo app needs a development build, not Expo Go. Run [`lynkeus status`](#lynkeus-status) to see what is left.

Running it again changes only what is missing: it answers that the entry already mounts the agent and that the Babel configuration already has the plugin. When it cannot edit the Babel configuration, it prints the line to add by hand.

### `lynkeus status`

```bash
lynkeus status [--offline]
```

Says what the project has of Lynkeus and what is missing, and where cases can run on this machine. It is the first command to run in a project you do not know. Each line starts with `✓` when it holds, `✗` when something needed is missing, or `○` when something optional is missing; each `✗` and `○` says what fixes it:

- `lynkeus-agent` is a dependency and is installed.
- The app's entry mounts the agent, and in a React Native CLI app `babel.config.js` has `lynkeus-agent/babel`.
- The project has a token, and in an Expo app Expo is given it.
- An app is attached, and on which port Lynkeus listens. An app on a Lynkeus FastSim host is said to be there (`an app is attached (ios, on a FastSim iOS host, port 8123)`), so it is not taken for a Simulator that is up. This is the only check that waits, and it runs only when everything above holds. When several apps dial the port (the iOS Simulator's and the emulator's development builds), the line lists each with its device, says which one this session drives and which one it turns away, and how to drive the other: `case run --on android` and `why --on android`, or close the driven app so the other attaches. The line names the app's bundle id when the agent gives it. An app on a Simulator, emulator or phone in a build without the Lynkeus native module (another build installed over the one `setup` made, or one built before `lynkeus-agent` was added) fails this check with the command that rebuilds it; `case run` refuses it the same way rather than taking it for the headless host.
- Without `--offline`, a Metro on port 8081 (`RCT_METRO_PORT`) that serves another project, such as another worktree of the same repository, fails a line of its own: an app opened now would load that project's JavaScript. The React Native CLI's Metro says which folder it serves; Expo's does not, and is not checked. Neither is Metro when the project's targets (`cases.targets`) are all FastSim or headless, which never load the app from Metro.
- There are cases to run. `lynkeus case init` writes an example.
- CI runs the cases on pull requests, and with `gh` how its last run ended. Optional.
- Runs can be pushed to the report service. With a key (`LYNKEUS_REPORTS_KEY`, or `.lynkeus/reports.env`), one call checks that the service takes it and that the organization's plan takes this project, and the line says why when not: refused, or the organization's plan not taking another project. Without a key it is optional, unless the configuration says runs are pushed. The key is never printed.

Then, under **Where cases can run on this machine**: the booted iOS Simulators, the Android emulators and phones `adb devices` lists, whether the app can run headless (jest, Testing Library and `lynkeus-headless` installed and the entry written), and whether Lynkeus FastSim is installed. With FastSim installed, one call checks with lynkeus.io that this machine may start it: a FastSim the organization cannot use, or with nothing to sign in with, is said with the reason and not recommended. Without FastSim installed, it asks lynkeus.io once a day whether the signed-in organization (or the key's) has it, and says so: "your organization has it" with the install command, or "your organization does not have it enabled". With no sign-in or key, the line says that this is not known here and that `lynkeus login` lets status ask. The last line recommends one for day-to-day work and one for CI, and FastSim only when the project's targets, if declared, include it. Without `--offline`, `status` also:

- runs `adb reverse tcp:<port> tcp:<port>` on every Android emulator, or only on the device you named (`--device`, `LYNKEUS_DEVICE`, `device` in `lynkeus.config.json`), so the app reaches Lynkeus at `localhost` as well as at `10.0.2.2`, and says which it reversed. A phone on adb that nobody named is left alone, and its line says how to name it;
- in an app with `expo-dev-client`, marks the dev menu's onboarding sheet as seen and hides its floating button on each booted simulator and emulator where the app is installed. Both are native views over the app that no step can press through. They take effect at the app's next launch. The same happens once when an app attaches on a simulator or emulator.

| Flag | Meaning |
|---|---|
| `--offline` | Check the files only. Do not wait for a running app. |

### `lynkeus setup`

```bash
lynkeus setup [--platform <name>] [--device <name>] [--rebuild] [--targets <proposed|list>]
```

Takes an app from nothing to attached in one command, and is what an AI agent calls instead of running builds, Metro and `simctl` or `adb` through its shell. In order:

1. **`init`**, when [`lynkeus status`](#lynkeus-status) finds the agent not set up. Its whole answer goes to `.lynkeus/runs/setup/init.txt`. When the package manager could not install `lynkeus-agent`, the line says what it answered; when the project's minimum release age held back a release this new (Yarn's `npmMinimalAgeGate`, pnpm's `minimumReleaseAge`, npm's `min-release-age`, Bun's `minimumReleaseAge`), it names the exception that package manager takes for Lynkeus's packages.
2. **The device**, for each platform: `--platform` (`ios`, `android`, or both), else the `ios` and `android` in `cases.targets`, else the platforms the app builds for (iOS only on a Mac). It takes a booted Simulator, or a running emulator or phone, preferring the one `--device` or the configuration names. With none up, it boots only the one the project names: `device` (a Simulator's name or udid) or `avd` (an emulator) in `lynkeus.config.json`, or `--device`. `init` writes no `lynkeus.config.json`; create it to set those keys, or pass `--device`. With nothing to boot, the answer lists the Simulators or AVDs this machine has. It says what it booted, with the command that shuts it down. It never wipes a device.
3. **Metro**, when nothing answers on port 8081 (`RCT_METRO_PORT`): `npx expo start --dev-client` or `npx react-native start`, with a clean cache after `init` changed the app, its log in `.lynkeus/runs/setup/metro.log`. A Metro that was already running when `init` changed the app is not restarted for you: it would hand the app a bundle without the token. Neither is one that serves another project (another worktree, say): `setup` stops at this step and names the folder it serves, since the app would load that project's code. Stop it, or give this app its own port with `RCT_METRO_PORT`. A Metro serving the folder above the app (a monorepo's) is taken.
4. **The development build**, with the project's own command: `npx expo run:ios --device <udid> --no-bundler`, `npx expo run:android --device <avd> --no-bundler`, `npx react-native run-ios --udid <udid> --no-packager` or `npx react-native run-android --deviceId <serial> --no-packager`. Its log is `.lynkeus/runs/setup/build-<platform>.log`. An app that does not build with the defaults says how in [`build`](/reference/configuration/#development-builds) in `lynkeus.config.json`: the iOS scheme and configuration, the Android variant, or the project's own command, and the environment the build needs. When the build `setup` made last is installed and nothing it depends on changed (the dependencies, `app.json`, `.env.local`, the `build` config), it launches that build instead; `--rebuild` builds anyway. When `setup` never built for the platform and the app is installed from a build of the project's own, it opens that one first and keeps it when it attaches. A failed build of an app with several shared schemes or product flavors names them and the `build` key that picks one, with the project's own run scripts as the other way. When the prepare steps or the build change files in the repository, such as `ios/Podfile.lock` after `pod install`, the build's line names them, so you can keep or revert them. `pod install` runs only when the Pods are missing or out of step with the lockfile.
5. **The launch and the attach**: the build opens the app; when it does not attach within two minutes, `setup` launches it once more and waits again. When the app still does not attach, `setup` checks whether a process of it runs on the device, and says so when none does (it never started, or quit at once) instead of calling it launched.
6. **`status`**, whose gaps and advice end the answer; the whole of it is in `.lynkeus/runs/setup/status.txt`.

An app of the platform that is already attached skips the device's build and launch, so running `setup` again is cheap. The answer is a line per step. A failed step answers with the last lines of its log that say why, at most 15, and the log's path. Over MCP, the long steps send progress notifications to a client that asks for them.

| Flag | Meaning |
|---|---|
| `--platform <name>` | `ios`, `android`, or both (repeat the flag or separate with commas). |
| `--device <name>` | With one platform: the Simulator (name or udid), emulator (AVD name or `adb` serial) or phone (serial) to use. One that is not up is booted, a Simulator or an AVD. |
| `--rebuild` | Build again even when the build `setup` made last is installed. |
| `--targets <proposed\|list>` | Write `cases.targets`, once the person has said where cases must pass. Without it, `setup` only proposes them, as `status` does. |

### `lynkeus setup guide`

```bash
lynkeus setup guide [step] [--choose <option>] [--offline]
```

Walks a project through everything a case needs, one step at a time: `app`, `backend`, `data`, `sign-in`, `targets`, `case`, `reports` and `ci`. The last two are optional. Over MCP it is the `setup_guide` tool.

Without a step it prints the list and, in full, the first step not done: what the project already shows (scripts, Docker files, the names of variables in `.env` files and the hosts they point at, never a value), the question for the person, each option with what it gives and what it costs, and what proves the step. A step is done when that proof exists, such as a backend that answers or a case that passed. Choosing an option does not complete it.

| Flag | Meaning |
|---|---|
| `--choose <option>` | Keep the person's answer for that step under [`setup`](/reference/configuration/#setup-answers) in `lynkeus.config.json`, and print what to do for it. |
| `--offline` | Do not ask the backend whether it answers. |

### `lynkeus guide`

```bash
lynkeus guide [topic] [section]
```

Prints one section of the Lynkeus skill. With a topic (`capabilities`, `cases`, `coverage`, `targets`, `evidence`, `ci`, `determinism` or `troubleshooting`) and no section, it prints the topic's sections, one line each. With both, it prints that section only: `lynkeus guide cases mocks`. Without a topic, it prints the index: the cheap way to write a case and each topic's sections. Over MCP it is the `guide` tool, for clients that do not load skills. See [AI agents](/guides/ai-agents/#the-lynkeus-skill).

### `lynkeus skill install`

```bash
lynkeus skill install [--force]
```

Installs the Lynkeus skill in `.claude/skills/lynkeus` and its Claude Code subagents `lynkeus-setup` and `lynkeus-runner` in `.claude/agents`, or updates them to this CLI's version. [`lynkeus init`](#lynkeus-init) runs it too. Each keeps a list of the files it wrote and their contents: `.lynkeus-skill.json` for the skill, `.claude/agents/.lynkeus-agents.json` for the subagents. When a file changed or went missing since, or when Lynkeus did not write it, that part is left as it is, and the output says so. See [Subagents for routine work](/guides/ai-agents/#subagents-for-routine-work).

| Flag | Meaning |
|---|---|
| `--force` | Replace the skill and the subagents even when their files were changed. |

## os

Commands for what the outside world hands the app: links, the clock, sensors, the network and the simulator.

Commands marked **Headless** work only when the app runs under the headless host. Commands marked **Simulator** reach a simulator from outside, through `xcrun simctl`, and some of them an Android emulator through `adb`; each says which. They need the app's bundle id or application id, from `--app` or `app` in `lynkeus.config.json`. `os deeplink`, `os appstate` and `mock` work on both.

Most of these commands also answer to a short alias without `os`; the grouped names are the documented ones.

### `lynkeus os deeplink`

```bash
lynkeus os deeplink <url>
```

Opens a URL in the app, as the OS would hand it over. Alias: `deeplink`.

| Argument | Meaning |
|---|---|
| `url` | The link, such as `myapp://pay/abc` or an `https://` URL. |

### `lynkeus os notification`

```bash
lynkeus os notification [--data <json>] [--title <text>] [--body <text>] [--url <url>] [--id <id>] [--cold]
```

A push notification the person taps. Without `--cold` the app is running, and its agent fires the open event of each notification library it uses (React Native Firebase messaging, expo-notifications, notifee, PushNotificationIOS); it answers which heard it, and fails when none listens yet. With `--cold` the tap launches the app: the host keeps the notification, the app starts again, and each library's initial-notification call answers it once. `--cold` works on headless and Lynkeus FastSim only. In a case it is `app.notification`. Alias: `notification`.

| Flag | Meaning |
|---|---|
| `--data <json>` | The payload's custom keys, the ones the app's handler reads. |
| `--title`, `--body` | The notification's text. |
| `--url <url>` | A link it carries, opened as the OS hands one; with `--cold`, the launch URL. |
| `--id <id>` | Its id; one is made up when absent. |
| `--cold` | The tap launches the app. |

### `lynkeus os appstate`

```bash
lynkeus os appstate <state> [--app <bundleId>]
```

Makes `AppState` listeners see a change. Send `background` and then `active` to test what refetches or locks again on return. On the headless host, the host answers it. On a simulator or an emulator, the OS moves the app for real, and the CLI waits for the app to attach again after `active`. Alias: `appstate`.

| Argument | Meaning |
|---|---|
| `state` | `active`, `background` or `inactive`. `inactive` works on the headless host only. |

| Flag | Meaning |
|---|---|
| `--app <bundleId>` | On a simulator or an emulator: the app to bring back. Default: `app` in `lynkeus.config.json`. |

### `lynkeus os network`

```bash
lynkeus os network <state>
```

**Headless.** Airplane mode: requests fail, open sockets drop and NetInfo listeners hear it. Alias: `network`.

| Argument | Meaning |
|---|---|
| `state` | `off` or `on`. |

### `lynkeus os clock`

```bash
lynkeus os clock [--now <iso>] [--advance <ms>] [--reset] [--settle]
```

**Headless and Lynkeus FastSim.** Sets what `Date` answers; `--advance` moves the clock and runs the timers that fall due; `--settle` runs what is pending. Alias: `clock`.

| Flag | Meaning |
|---|---|
| `--now <iso>` | Set the time, as an ISO 8601 date. |
| `--advance <ms>` | Move the clock forward and run every timer and interval that falls due inside it. |
| `--reset` | Go back to the real clock. |
| `--settle` | Run everything pending to idle without letting time pass. Applied after the flags above. |

```bash
lynkeus os clock --now 2027-01-01T00:00:00Z
lynkeus os clock --advance 5000 --settle
```

**`--advance`** works like `jest.advanceTimersByTime`. The clock moves forward by that many milliseconds and every `setTimeout` and `setInterval` due inside them runs, in due order, each at its own due time: `Date` answers that instant inside the callback, and a timer it sets for later is counted from it. A five-second `setTimeout` fires on `--advance 5000` and stays pending on `--advance 4000`, and an interval of one second runs three times on `--advance 3500`. Nothing is waited for. Promise work a callback sets off (a `.then`, an `await`) runs before the next timer does, and `requestAnimationFrame` callbacks inside the window run too. `--now` and `--reset` come first and move only what `Date` answers; they never run a timer.

The answer to `--advance` has two fields:

| Field | Meaning |
|---|---|
| `advancedMs` | How far the clock moved. On Lynkeus FastSim, with `--settle`, it counts everything the virtual clock moved in the command. |
| `nextDueMs` | Milliseconds until the next timer is due after the advance, or `null` when none is. |

A timer that sets itself again as fast as it runs (a `setInterval` of 1 ms over an hour, a `setTimeout` that calls itself with no delay) would keep the window open forever, so the advance stops after 100,000 timer runs and fails with an error that says how far it got. Advance in shorter steps, or clear the timer first. `--reset` returns what `Date` answers to the real clock but does not undo timers that already ran. On Lynkeus FastSim the virtual clock cannot go back, so a reset drops only the offset `--now` set. A Lynkeus FastSim or `lynkeus-headless` older than this change only moves `Date` on `--advance`, and the command fails saying so. A Simulator or emulator has no `clock` command, so `--advance` there is `unsupported` as a case step.

**`--settle`** runs what is pending now (microtasks, timers due at this instant, queued renders) until nothing is, and stops there. It does not wait for work that is due later, so a `setTimeout` of ten seconds stays pending. The answer says what happened:

| Field | Meaning |
|---|---|
| `settled` | `true` when nothing was left to run. `false` when something keeps re-arming itself, such as a `requestAnimationFrame` loop, and never goes quiet. |
| `inFlight` | How many requests the app still waits for. Settle does not wait for them. |
| `nextDueMs` | Milliseconds until the next timer is due, or `null`. |
| `advancedMs` | How far the clock moved. On Lynkeus FastSim it is `0` for a bare `--settle`: the virtual clock did not move. |

How it differs from [`idle`](#lynkeus-idle), which waits until the screen has stopped committing: `idle` lets time pass, so on Lynkeus FastSim the virtual clock runs ahead while it waits and a toast or a carousel can come and go. `--settle` leaves the clock where it is. Use it after `--advance` to see exactly what that much time causes, or after a press to get past the work it sets off without moving on to what comes next.

On the headless host time cannot stand still, because timers also run on real time; settle takes a few milliseconds of event-loop turns and ends once the screen has not committed for three in a row. A Simulator or emulator has no `clock` command: as a case step (`app.clock: { settle: true }`) it is `unsupported`, and from the command line it answers `Unknown method`. A Lynkeus FastSim or `lynkeus-headless` older than this option answers without `settled`, and the command fails saying so.

### `lynkeus os biometrics`

```bash
lynkeus os biometrics [--available <kind>] [--next <success,fail,cancel>] [--fallback <outcome>]
```

Sets the biometric sensor and what the next prompts answer. **Headless** for all of it. On an iOS simulator, only `--available` works: it enrolls Face ID or Touch ID, or none. A device's prompts answer the person in front of it. Alias: `biometrics`.

| Flag | Meaning |
|---|---|
| `--available <kind>` | `FaceID`, `TouchID` or `none`. |
| `--next <success,fail,cancel>` | The outcomes of the next prompts, in order, comma-separated. |
| `--fallback <outcome>` | What a fallback prompt answers. |

```bash
lynkeus os biometrics --available FaceID --next fail,success
```

### `lynkeus os scan`

```bash
lynkeus os scan <value> [--type <qr|ean13|…>]
```

**Headless.** Hands a value to the code scanner of the open camera. Alias: `scan`.

| Argument | Meaning |
|---|---|
| `value` | What the code carries. |

| Flag | Default | Meaning |
|---|---|---|
| `--type <qr\|ean13\|…>` | `qr` | The code type. |

### `lynkeus os gallery`

```bash
lynkeus os gallery [uri] [--cancel] [--name <name>] [--mime <type>]
```

**Headless and Lynkeus FastSim.** Sets what the next image picker answers (react-native-image-picker's `launchImageLibrary` and `launchCamera`). Each call queues one answer for one pick; a pick with nothing queued is a cancel. On FastSim a path on this machine goes to the app as its `file://` URI. Alias: `gallery`.

| Argument | Meaning |
|---|---|
| `uri` | Optional. The file the picker returns. |

| Flag | Meaning |
|---|---|
| `--cancel` | The user canceled the picker. |
| `--name <name>` | The file name reported. |
| `--mime <type>` | The MIME type reported. |

```bash
lynkeus os gallery ./fixtures/id.jpg --name id.jpg --mime image/jpeg
```

### `lynkeus mock`

```bash
lynkeus mock [route] [--status <code>] [--body <json>] [--delay <ms>] [--times <n>] [--sticky] [--lost] [--patch <json>] [--remove <paths>] [--hold] [--release] [--socket <url part>] [--message <text>] [--drop] [--clear] [--list]
```

Answers a request before it reaches the network, or holds it there until you let it go. On the headless host, the host stands in for the network. On a device, a simulator or an emulator, the agent answers inside the app. A rule without `--sticky` is dropped by the app's `reset` command.

A request that a rule answered, or lost, is marked `mocked`: `lynkeus requests` and `lynkeus trace` show `(mocked)`, and so does a failed case's evidence. The reasons a failed case prints read only what the server answered, so a 500 your own rule made is never blamed on the backend. The agent marks the answers of its own mocks. A layer below it, such as the headless host's network, marks its answers with the response header `x-lynkeus-mocked`.

| Argument | Meaning |
|---|---|
| `route` | Optional. `'GET /path'`. A bare path matches any method. The path matches when the request's path and query contain it, or as a regular expression when it starts with `^`. `*` stands for one path segment or part of one, `**` for any number of them. Give the path alone: a full URL is refused, and so is a route that ends in `$` without a leading `^`. |

| Flag | Default | Meaning |
|---|---|---|
| `--status <code>` | `200` | The HTTP status to answer. |
| `--body <json>` | | The JSON body to answer. |
| `--delay <ms>` | | Answer after this long. |
| `--times <n>` | no limit | Apply the rule only this many times: 1 or more. `0` is refused (exit 2); leave the flag out for a rule with no limit. |
| `--sticky` | | Keep the rule across an app reset. The headless host honors it; on a device the agent keeps no sticky rules. |
| `--lost` | | Send the request to the server and lose only its answer: the app sees a failed request, and the server has acted on it, as after a dropped connection. A lost request gets no answer to shape, so `--status`, `--body` and `--delay` with it are refused (exit 2). |
| `--patch <json>` | | Let the request reach the server and merge this JSON object into the JSON body of its answer before the app reads it: objects key by key, any other value replaces. In a list's place, `{"$add":[…]}` adds items to the server's list and `{"$remove":[…]}` takes them out. The server's status and headers stay. The agent applies it in the app on every target (it needs `lynkeus-agent` 0.7.7 or later), and a request it changed is marked `patched`. Refused (exit 2) with `--status`, `--body`, `--delay`, `--lost`, `--hold` or `--release`, or when the value is not a JSON object. `--clear` drops patches too and `--list` shows them. |
| `--remove <paths>` | | With or without `--patch`: let the request reach the server and delete these keys from the JSON of its answer, dotted paths separated by commas or a JSON list (`user,data.items.0`). A `null` in `--patch` sets null and does not delete. An agent that predates it fails the command. |
| `--hold` | | Hold the requests that match the route (required) where they are, until `--release`. Takes no answer to shape: `--status`, `--body`, `--delay` and `--lost` with it are refused (exit 2). With `--times n` only the first `n` are held. With `--sticky` the gate survives an app reset on the headless host. |
| `--release` | | Let the held requests go on: all of them, or those that match the route. They go to a rule or to the network, oldest first. The gate stays, so the next matching request is held again. |
| `--socket <url part>` | | Instead of a route: act on the messages a WebSocket brings the app, on the sockets whose URL holds this (a regular expression with a leading `^`). Goes with one of `--drop`, `--hold`, `--release`, or `--patch` and `--remove`. |
| `--message <text>` | | With `--socket`: only the messages whose text holds this, as the server sent it (a regular expression with a leading `^`). |
| `--drop` | | With `--socket`: the app never gets the matching messages. |
| `--clear` | | Drop every rule and gate, and let whatever is held go on. |
| `--list` | | Show the rules and gates, and what is held and for how long. |

```bash
lynkeus mock 'GET /api/orders' --status 500 --delay 3000
lynkeus mock '/api/orders' --body '[]' --times 1
lynkeus mock 'POST /api/checkout' --lost
lynkeus mock 'GET /api/orders' --hold     # the screen shows its loading state, and keeps it
lynkeus mock --release                      # the request goes on and the list arrives
lynkeus mock --clear
```

**Holding.** `--hold` is a gate in front of everything else: a matching request waits before any rule or the network sees it, and to the app it is a request that has not answered yet. Use it to look at a loading state for as long as you need, or to make two requests arrive in an order you choose. When the request is released, the rule or the network answers it as it would have. On the headless host an app `reset`, and everywhere `--clear`, release whatever is still held (Lynkeus FastSim keeps rules and gates across a `reset`, since each case has its own host), so nothing is left waiting, and a request the app aborted meanwhile is not sent when released.

A held request is not waited for: `lynkeus idle`, a screenshot's `--settle` and [`lynkeus clock --settle`](#lynkeus-os-clock) all go on without it, because the point of holding it is to look at the loading state. `lynkeus requests` and `clock --settle` report it apart, as `held`, and leave it out of `inFlight`. It works on the headless host, on a device or simulator through the agent, and on Lynkeus FastSim.

### `lynkeus os permissions`

```bash
lynkeus os permissions <action> <service>
```

**Simulator and emulator.** Grants, revokes or resets a permission for the app. On an Android emulator only `grant` and `revoke` exist, and the service is an Android permission: `CAMERA` or `android.permission.CAMERA`.

| Argument | Meaning |
|---|---|
| `action` | `grant`, `revoke` or `reset`. |
| `service` | On iOS: `camera`, `photos`, `photos-add`, `location`, `location-always`, `microphone`, `contacts`, `contacts-limited`, `calendar`, `reminders`, `media-library`, `motion`, `siri` or `all`. On Android: a permission name. |

### `lynkeus os push`

```bash
lynkeus os push <payload>
```

**Simulator (iOS only).** Delivers a push notification to the app. A bare notification such as `{"alert":"…"}` is wrapped under `aps` for you.

| Argument | Meaning |
|---|---|
| `payload` | The notification as JSON, such as `'{"alert":"…"}'`, or a `.json` file. |

### `lynkeus os appearance`

```bash
lynkeus os appearance <mode>
```

**Simulator and emulator.** Switches between light and dark.

| Argument | Meaning |
|---|---|
| `mode` | `light` or `dark`. |

### `lynkeus os location`

```bash
lynkeus os location <where>
```

**Simulator and emulator.** Sets where the device is. `clear` works on iOS only.

| Argument | Meaning |
|---|---|
| `where` | `<lat>,<lon>`, or `clear`. |

### `lynkeus os language`

```bash
lynkeus os language [tag] [--app <bundleId>]
```

**Simulator and Android.** Acts on the device the app is attached to. On an iOS Simulator it relaunches the app in a locale, and every later relaunch Lynkeus makes of that app on that Simulator (`app.relaunch`, the relaunch before a case, bringing the app back to the front) passes the same launch arguments, kept in `~/.cache/lynkeus/launch-args/`; on an Android emulator or phone it sets the app's own locale with `cmd locale set-app-locales`, which needs Android 13 (API 33) or later and fails with that reason below it; the app is stopped and launched again either way. A host (headless, FastSim) has no language to switch: the language it already runs in passes, and another is unsupported there (pin it with `launch.locale`). It sets the system's language for the app, not the app's own choice: an app that stores a language of its own (an in-app picker saved in its storage) reads that first and keeps it across relaunches, so reset that in the app too (its reset command, or clearing its storage).

| Argument | Meaning |
|---|---|
| `tag` | Optional. A language tag such as `de-DE` or `en-US`. Without it, the locale in `lynkeus.config.json`. |

| Flag | Meaning |
|---|---|
| `--app <bundleId>` | The app to relaunch. Without it, the app in `lynkeus.config.json`. Over MCP it is the `app` argument of `os_language`. |
| `--device <udid\|name\|serial>` | The simulator or the emulator or phone (adb serial) to act on, when more than one is up. Without it, the device the app is attached to. Over MCP it is the `device` argument; the other `os` commands that act on a simulator or emulator take it too. |

## map

Commands for what Lynkeus knows before it touches anything, read from the app's source and learned from walking the app. Everything they write lives under `.lynkeus/` in the app's folder.

### `lynkeus map build`

```bash
lynkeus map build [--as-base]
```

Reads the source once and writes routes, `testID`s and navigations to `.lynkeus/graph.json`. Most other `map` commands need this file. Navigations include `popTo`, `jumpTo` and `dismissTo`, and the methods an app adds to its navigation object (`navigation.resetTo('Home')`).

You rarely need to run it. A command that reads the graph builds it first when the file is missing. It builds it again when a source file the graph was read from has changed or gone, or when a folder holding one has a new file. The check only reads file dates. Run `map build` yourself to see what was read and what could not be, or to keep a base for `map check`.

| Flag | Meaning |
|---|---|
| `--as-base` | Also keep it as `graph.base.json`, for `map check` to diff against. |

### `lynkeus map screens`

```bash
lynkeus map screens
```

Lists every route in the graph, and every route a run has actually opened.

### `lynkeus map show`

```bash
lynkeus map show <route>...
```

Lists the `testID`s and navigations a screen is likely to have, as read from source. It also says how often the screen was read on a running app, or, when it was not, which cases went through it on their last passing run. A screen that `crawl` stood on counts as read, with the `testID`s it found there.

Two more lists come quoted from the source, with the file and line where they help: what each control waits for (its `disabled` expression, the conditions it is rendered under), and every call that opens the screen, with its conditions. A `where:` list says what the names in those conditions are. A condition set in another file stays a name.

| Argument | Meaning |
|---|---|
| `route` | One or several routes, such as `Settings.Main Settings.Security`. |

### `lynkeus map paths`

```bash
lynkeus map paths <route>
```

Lists what leads to a route: edges observed in runs first, then edges read from source. Observed edges come from crawls and from every press a case, a flow, a session or an MCP client makes that lands on another route or opens or closes a sheet.

| Argument | Meaning |
|---|---|
| `route` | The route, such as `Checkout.Confirm`. |

### `lynkeus map plan`

```bash
lynkeus map plan [--from <Route>] [--to <Route>]
```

Gives directions from one route to another: which buttons to press, screen by screen. Alias: `plan`.

The presses it uses come from the route graph and from what runs and `crawl` saw (`.lynkeus/edges.jsonl`). A back or close control (`header-back-button`, `Go back`) is never one of them, because it goes wherever the app came from, and neither is a control seen leading from one screen to several different ones.

| Flag | Meaning |
|---|---|
| `--from <Route>` | The starting route. |
| `--to <Route>` | The destination route. |

```bash
lynkeus map plan --from Settings.Main --to Settings.Profile
```

### `lynkeus map impact`

```bash
lynkeus map impact <file>… [--depth <n>] [--direct]
```

Lists the screens a change can reach, nearest first.

| Argument | Meaning |
|---|---|
| `file` | The changed source files. |

| Flag | Default | Meaning |
|---|---|---|
| `--depth <n>` | `4` | How many imports away to look. |
| `--direct` | | Only the screen and the files that import it. |

### `lynkeus map ci`

```bash
lynkeus map ci [--force] [--depth <n>] [--cases]
```

Writes `.github/workflows/lynkeus-map-check.yml` in the app. On every pull request the workflow builds the map from the sources (no app and no device), runs `map check` against the base branch and keeps one comment on the pull request up to date with the screens its diff reaches.

| Flag | Default | Meaning |
|---|---|---|
| `--force` | | Overwrite the workflow if it exists. |
| `--depth <n>` | `4` | How many imports away the check looks. |
| `--cases` | | Add a job that runs the cases the pull request reaches (`lynkeus ci --affected`) on the headless and FastSim targets in `cases.targets`. It needs a backend (`ci.backend`) and these repository secrets: `LYNKEUS_TOKEN`, `LYNKEUS_CLOUD_KEY` for FastSim, and `LYNKEUS_REPORTS_KEY` when CI runs are pushed. See [Running on CI](/guides/ci/#checks-that-need-no-app-map-ci). |

### `lynkeus map check`

```bash
lynkeus map check [--base <ref>] [--graph-base <file>] [--depth <n>]
```

Describes a branch from the app's side: the screens its diff reaches, and the routes, navigations and `testID`s that changed.

| Flag | Default | Meaning |
|---|---|---|
| `--base <ref>` | `main` | The git ref to diff against. |
| `--graph-base <file>` | `.lynkeus/graph.base.json` | The graph to diff against. |
| `--depth <n>` | `4` | How many imports away to look. |

### `lynkeus map changes`

```bash
lynkeus map changes [--last <n>]
```

Lists the `testID`s that appeared, disappeared or moved on a recorded screen since it was last read. It reads what `lynkeus screen --record` keeps.

| Flag | Default | Meaning |
|---|---|---|
| `--last <n>` | `30` | How many changes to list. |

## Runs

Commands that run something from start to end: flows, cases, smokes, crawls and recordings, `lynkeus ci`, the fixtures commands, and the commands that send a run to the hosted report service or tidy the runs on disk.

### `lynkeus run`

```bash
lynkeus run <flow.json> [--var <k=v>] [--screenshots] [--diff] [--events]
```

Replays a flow (a JSON file of steps) with variables, and reports per-step timing, route and errors.

| Argument | Meaning |
|---|---|
| `flow.json` | The flow file. |

| Flag | Meaning |
|---|---|
| `--var <k=v>` | A flow variable. Repeatable. |
| `--screenshots` | Take one screenshot per step. |
| `--diff` | Print what changed on screen after each step. |
| `--events` | Keep the app's analytics events per step, in `events.jsonl` in the run folder. This empties the app's event buffer. |

```bash
lynkeus run flows/login.json --var phone=1155550123 --diff --screenshots
```

### `lynkeus events`

```bash
lynkeus events [--run <dir>] [--name <regex>]
```

Shows what the app told its analytics. Without `--run`, it shows what the app has recorded so far and leaves the buffer as it is. With `--run`, it shows the events a `run --events` kept, each with the step and the route it happened on.

| Flag | Meaning |
|---|---|
| `--run <dir>` | A run folder, or `last`. |
| `--name <regex>` | Only events whose name matches. |

### `lynkeus events diff`

```bash
lynkeus events diff <before> <after>
```

Compares the same flow on two builds: the events that appeared, disappeared or changed shape.

| Argument | Meaning |
|---|---|
| `before` | A run folder (from main). |
| `after` | A run folder (from the branch), or `last`. |

### `lynkeus funnel check`

```bash
lynkeus funnel check <name> [--run <dir>]
```

Checks that a run produced a funnel: every step, in order, with the properties it needs. Exits with 1 when a step is missing, out of order, or has the wrong shape.

A funnel is the file `.lynkeus/funnels/<name>.json`:

```json title=".lynkeus/funnels/signup.json"
{
  "steps": [
    { "event": "signup_started", "props": { "source": "string", "step": "number" } },
    { "event": "signup_completed" }
  ]
}
```

A property names a type the dashboard needs, or a value it filters on.

| Argument | Meaning |
|---|---|
| `name` | The funnel's name. |

| Flag | Default | Meaning |
|---|---|---|
| `--run <dir>` | `last` | A run folder, or `last`. |

### `lynkeus funnel report`

```bash
lynkeus funnel report [--last <n>]
```

Shows, across the recorded runs, which funnel steps some run produces and which none does.

| Flag | Default | Meaning |
|---|---|---|
| `--last <n>` | `50` | How many recent runs to read. |

### `lynkeus flake`

```bash
lynkeus flake <flow.json> [--times <n>] [--var <k=v>]
```

Runs the same flow n times and reports how often it passes, and the step and error it fails on.

| Argument | Meaning |
|---|---|
| `flow.json` | The flow file. |

| Flag | Default | Meaning |
|---|---|---|
| `--times <n>` | `5` | How many runs. |
| `--var <k=v>` | | A flow variable. Repeatable. |

```bash
lynkeus flake flows/login.json --times 10
```

### `lynkeus smoke`

```bash
lynkeus smoke [Route.Prefix]… [--params <file>] [--screenshots] [--read-only] [--overlay-when <target>] [--overlay-flow <flow.json>]
```

Opens every route not known to require params (or only the routes under the prefixes given) and records what renders. Which ones require them is read from the app's `…ParamList` types (`--params`, else `app/navigation/types.d.ts`, else wherever the sources declare them): a route typed `undefined` or with only optional keys is opened, and so is one whose params cannot be read. Whatever its type says, a route whose screen reads `route.params` with no default (`route.params.id`, `const { id } = route.params`, `'id' in route.params`) is not opened either, because it would throw; `route.params?.id` and `route.params ?? {}` are fine. It jumps with `app.nav`, so sign in first for the screens behind it. A screen inside a tab or stack that is not open yet is reached through its parent navigator (`navigate('Main', { screen: 'Wallet' })`), found in the route graph's nesting. In a navigator built from one object, a screen in the stack of a tab is reached through that tab too (`navigate('Shop.Tabs', { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } })`): the graph keeps the tab around it. When the graph cannot place it, smoke tries it under each navigator route in turn. A screen its navigator declares only under a condition (`{isTester && <Stack.Screen …>}`) that does not hold for the session's user is reported with that condition and its line, not as a screen no navigator has. When no navigation reaches it, such as a tab of a tab bar that is not open, which the app opens only from its own tab press, smoke opens it the way earlier runs reached it: it goes to the screen where a recorded press led there (`.lynkeus/edges.jsonl`) and presses it, trying up to three presses, the most often seen first. A route that crashes the app as it opens (`App disconnected mid-call`) is also counted with the ones that need params, "crashed when opened without params", and smoke starts the app again for the rest. A system alert or permission prompt that a screen raises (the camera's, say) becomes that route's problem, named with what it asks for, such as "it asks for camera permission". Smoke closes it before the next route, with its deny button when the alert's words are listed (in English, Spanish, Portuguese, French, German or Italian, as the device is set) and with a relaunch otherwise, and never leaves one in front at the end, where it would leave the next case run's app inactive. A prompt it cannot close stops the run at that route: every route behind it would only relaunch the app and fail. The answer says to answer it on the device, or to grant the permission before the run with `os permissions grant <service>` (a Simulator keeps a prompt that was already showing, even after the grant). A view a route opens over the whole window and leaves there (a scanner, a sheet the app holds above its navigation) would cover every route after it: when the controls it held are still on the next route's screen, smoke starts the app again and opens that route once more, so its screenshot and its problems are its own. A view that is still there after the relaunch belongs to the app and is left alone from then on. A screen whose controls are all covered by a view over the whole window has that as its problem, `every control on it is covered: a touch reaches #scanner-back, "Scan a code" instead, a view in front of the screen`. A route that is a navigator (its file declares other routes, a tab bar say) is not opened, since navigating to it fails; its screens are, and the answer lists the navigators it left out. Name one whole to open it anyway. A route that throws while rendering leaves a red box and no navigation, which the route after it finds. If the error the app logged is a TypeError (what a screen opened without the params it reads throws), smoke counts that route with the ones that need params and names it with the error, rather than as a failure; any other error becomes that route's problem. A route that threw or crashed the app this way stays out of later smoke runs, which say why, until you name it exactly (`lynkeus smoke Orders.Detail`). A params type that is a union of objects each with a required key counts as requiring params. Then smoke restarts the app without clearing its data (a session stays signed in): on a Simulator, emulator or phone it terminates and launches the app by its id (`--app`, `app` in `lynkeus.config.json`, or the one the agent said), and on FastSim or the headless host it asks the host, which needs no id (FastSim runs the app's JavaScript again in the same process, the headless host mounts the app again). A crash that takes the app's connection with it leaves nobody to ask: on a FastSim host that `fastsim start` started, smoke starts that host again on the same bundle, and the skipped route names the JavaScript error from the host's log. `crawl` names that error too when the app leaves under it. It then runs the `cases.interruptions` on screen and `crawl.login` as crawl does, goes back to the route it started on and opens the next route again, up to five times in one run. It stops early, saying why and how many routes it did not try (`summary.json` lists them), when the app comes back from a restart without its navigation (it may restore the route that broke it) or when three routes in a row fail with the same error. With `"logbox": "dismiss"` LogBox stays closed throughout, and each error it closed becomes a problem of the route that was open. Each screen is written under `.lynkeus/runs/smoke/<time>`, with `summary.json`. Over MCP it is the `smoke` tool: it answers how many screens are clean, the ones with problems and where the files are. Reach for it when the question is whether each screen opens: one run checks them all, where a case per screen takes many. It writes no case, so `case coverage` does not count what it opened.

| Argument | Meaning |
|---|---|
| `Route.Prefix` | Optional. Only routes under these prefixes. |

| Flag | Meaning |
|---|---|
| `--params <file>` | A route params type map, relative to the app. |
| `--screenshots` | Take one screenshot per screen. |
| `--read-only` | Answer every POST, PUT, PATCH and DELETE with a 403 before it leaves the app, through the same rules as `lynkeus mock`. Each screen smoke opens runs its own requests as it would for a person, writes included (a screen that creates something when it opens creates it for the signed-in user); without this flag the answer counts the writes sent. The rules are cleared at the end and set again after each restart, once `crawl.login` has signed in. |
| `--overlay-when <target>` | A target the app raises on its own, such as a lock screen or a rating prompt. |
| `--overlay-flow <flow.json>` | The flow that clears it. |

### `lynkeus crawl`

```bash
lynkeus crawl [Route] [--depth <n>] [--max <n>] [--to <Route>] [--fresh] [--overlay-when <target>] [--overlay-flow <flow.json>] [--login-flow <a.json,b.json>] [--var <k=v>] [--var-cmd <name='cmd'>] [--read-only] [--press-anything] [--toggles] [--verbose]
```

Presses every control it finds and learns where each one leads. What it learns feeds `map paths` and `map plan`.

The crawl finishes a screen before it goes anywhere, and remembers in `.lynkeus/frontier.jsonl` what it did not get to, so a second run continues instead of repeating.

It is read-only by default. Every press happens, but the moment one makes the app write (a `POST`, `PUT`, `PATCH` or `DELETE`) the crawl reports it, stops exploring past it, and never presses that control again. Controls that must not be pressed at all go under `crawl.never` in `lynkeus.config.json`. Lynkeus ships no list of its own, because which controls are irreversible depends on the app.

A press that sends the app to the background, such as a link that opens in the browser or a control that opens another app, leads outside the app. The crawl records what it opened, never presses that control again, and brings the app back to the front the way Lynkeus launches it (`simctl launch` on a simulator, the launcher intent on Android), so the app keeps its state. Only when the app does not come back is it relaunched. It needs the app's bundle id or application id: `app` in `lynkeus.config.json` or `--app`.

An in-app browser (`SFSafariViewController` on iOS, a Custom Tab on Android) or a native SDK's own screen can come up over the app without sending it to the background. Lynkeus can neither read it nor press through it, so the crawl treats it the same way: the press leads outside the app, it is never pressed again, the app is relaunched to close the view (nothing inside the app reaches its close button), and the crawl walks back to where it was. This also holds when the view comes up after the press has already answered: the next control's press fails under it, and the crawl blames the press before.

Switches, checkboxes and other toggles are not pressed by default. A toggle does not write to the backend the way a form does, but what it changes (a "hide balance" privacy switch, a notifications preference) can stay changed on the device and make later cases fail. The crawl knows a toggle by its role (`switch`, `checkbox`, `radio`, `togglebutton`), by a checked state, by a native switch inside the row it would press, by the component around it when that component's name says it is one (an app's own `Checkbox`, `ThemeToggle` or `RadioButton`, seen by `lynkeus-agent` 0.7.7 and later), or by a testID or label that names it as a word (`toggle-debug-button`, `notifications-switch`). The summary lists the ones it left alone. `--toggles`, or `crawl.toggles: true` in `lynkeus.config.json`, presses them too: each one is pressed again right after, to put the setting back, and a toggle the crawl could not flip back is listed as a problem.

Some buttons act as toggles without saying so: an eye icon that hides the balance is a plain button. When a press leaves the app on the same screen with the same controls, and only some words or values change anywhere on it (often on another element than the one pressed, like a balance that turns empty or masked), the crawl presses the button again to put it back. Its summary lists these presses with what changed (`#privacy-balance: "$120" → nothing`), and says when a second press did not make the screen read as it did before. A press that also sent a write is not pressed again, because a second press would write again; the summary says to undo it on the device. To keep the crawl off such a button entirely, add it to `crawl.never`.

A press made on a screen that `cases.interruptions` handles, such as a lock screen's keypad, is not learned as an edge, and neither are the presses of an interruption's own `do` steps. `case new` therefore does not draft a path through a passcode. When a project macro starts from the screen the case starts on (its first step waits for that screen), `case new` begins with that macro.

In a development build, React Native's LogBox can come up after a press (a render error, an uncaught exception, a `console.error`). The crawl lists it as a problem of that press, with the error LogBox shows, closes it from inside the app and goes on. With `"logbox": "dismiss"` in `lynkeus.config.json`, LogBox stays closed for the whole crawl and each error it would have shown is still listed with the press that caused it.

A press that signs out (a Log Out button) leaves the way back behind the sign-in: the app's root then holds only the sign-in screens, and the screen the crawl came from is not mounted. With `crawl.login` in `lynkeus.config.json`, a macro from `cases.macros` that signs in (such as `app.signIn`), the crawl runs that macro there, goes back and carries on; it also signs in first when it starts on the screen the macro waits for. A screen that only a signed-out app shows (Login itself) is pressed through once and then left, since the crawl never signs out to return to it. Without `crawl.login`, the crawl stops at the sign-in and its summary says so, naming the key to set.

A screen that needs route params (one whose code reads `route.params` with no default, as `smoke` finds) is never opened by name, even to go back to it: opened without its params, it would crash the app (`Cannot read property 'amount' of undefined`). The crawl reaches such a screen only by a press; where it would have opened it by name (to start there, resume there or come back to it), it leaves it and says so (`PaySummary is not opened by name: it needs params (amount); only a press leads there`).

Not every screen that fails to open by name is behind a sign-in. A screen inside a navigator that is not open at the moment, such as a tab of another tab bar, cannot be opened by name either. When that happens and the screen the crawl started from still opens, nothing signed out: the crawl leaves that one screen and carries on with the rest. Its summary lists such screens and suggests `crawl --from` one of them to finish what lies behind it.

After every relaunch it makes (to close an in-app browser, or to bring back an app that did not come to the front), the crawl first runs each of `cases.interruptions` whose `see` is on screen, then `crawl.login` when the screen or control it starts from is up. An app that shows a lock screen or a passcode on launch is let back in this way instead of reading as a press that signed out. When the crawl still stops at a sign-in after a relaunch, its summary says the cause may be such a screen and names both keys.

A crawl stays on the app it started on: another app dialing the port (a second device's development build) is turned away until it ends, even while the crawled app is behind the browser or restarting. Interactive sessions drop a press whose way back is not known, so no edge is recorded across a switch of app.

Over MCP, `crawl` is one of the default tools. A call there stops after one level and 12 presses unless it passes `depth` or `max`. It answers with a summary: the screens it stood on, the new edges, the problems, the presses it did not explore past because they wrote, and the presses that left the app and what they opened. It never sends one line per press.

| Argument | Meaning |
|---|---|
| `Route` | Optional. Where to start. Without it, the current screen. |

| Flag | Default | Meaning |
|---|---|---|
| `--depth <n>` | `1` | How many screens deep to go. |
| `--max <n>` | `80` | At most this many presses. |
| `--to <Route>` | | Walk toward this route and stop on arrival, instead of exploring everything. |
| `--fresh` | | Ignore what earlier runs already pressed. |
| `--overlay-when <target>` | | A target the app raises on its own, such as a lock screen or a rating prompt. |
| `--overlay-flow <flow.json>` | | The flow that clears it. |
| `--login-flow <a.json,b.json>` | | Flows that log in again after a reset, comma-separated. |
| `--var <k=v>` | | A flow variable. Repeatable. |
| `--var-cmd <name='cmd'>` | | A variable produced by a shell command when it is needed. Repeatable. |
| `--read-only` | | Answer every `POST`, `PUT`, `PATCH` and `DELETE` with a 403 before it leaves the app, so no press changes anything on the backend. `crawl.login` still signs in. |
| `--press-anything` | | Keep exploring past a press that wrote. For a disposable environment only. |
| `--toggles` | | Press switches, checkboxes and other toggles too, each flipped back right after. Same as `crawl.toggles: true`. |
| `--verbose` | | Print every recovery and decision. |

:::caution
`--press-anything` lets the crawl submit forms and delete things. Use it only against a backend you can throw away.
:::

### `lynkeus record`

```bash
lynkeus record [start|stop] [id] [--write] [--title <text>] [--out <flow.json>] [--so-far] [--screenshots]
```

Watches what a person does in the app.

In a terminal, Ctrl-C writes a flow with each step and what it caused; lines typed on stdin run as commands meanwhile.

It is also the quick way to turn a flow an agent drives into a case: `record start`, the presses and typing, then `record stop` drafts the case in one call instead of writing it step by step.

Over MCP (the `record` tool) or in `lynkeus session`, `record start` begins watching and returns at once, and `record stop [id]` drafts a case: a step per touch on its testID or text (with `nth` when several match), what was typed into the focused field (a masked one is left to fill), `app.wait` for each screen it led to and each write the app sent, the way to where the recording began, and a few `app.see` of where it ended. A touch that scrolled a list, or landed on nothing with a testID or text, is kept as a comment. `--write` saves it in the cases folder; run it with `case run` before relying on it. Commands other tools run meanwhile are recorded too. A view another process draws over the app (iOS's Save Password prompt after a typed sign-in) is handled as a case run handles it: a prompt with a Not Now button is answered, one with no words is relaunched past on the Simulator, and the draft gets an `on: ios` block that relaunches the app and waits for the screen under it. When nothing gets past it, `record stop` says so and what the person can do.

Each touch is named after the control it actually reached. The agent asks the native side what a touch at that point hits, so a press on an open bottom sheet or modal is the sheet's control, never the screen under it. A touch is a press unless the finger moved more than 10 points; past that it was a drag, and it stays in the draft as a comment. A swipe of a target made with `swipe` or `app.swipe` while recording becomes an `app.swipe` step, without the drag it was made of. A press made in the second before `record start` returned, such as the one that opened the screen, is the draft's first step. The way to where the recording began only goes through controls a case can press: a navigation the source shows no trigger for is left out. Apps on an agent before 0.7.7 trace none of this, so a press in a list that moved under the finger is still taken for a scroll there.

Touches are traced on Simulator and emulator development builds mounted with `auto()`. A headless host records routes and requests only; `record start` refuses it, and Lynkeus FastSim, saying so.

| Flag | Meaning |
|---|---|
| `--out <flow.json>` | Where to write the flow. |
| `--so-far` | Draft a flow from the trace as it stands, and stop. |
| `--screenshots` | Take one screenshot per touch, listed in `<out>.strip.md`. |

### `lynkeus snapshot`

```bash
lynkeus snapshot <name> [--update] [--pixels] [--tolerance <ratio>] [--no-freeze]
```

Keeps a baseline for a screen and compares against it: its tree, diffed like code, and on a simulator its pixels.

The tree is the screen as nested lines: kinds, labels, `testID`s, values and states, with no geometry. Baselines live under `.lynkeus/snapshots/`; what differs goes under `.lynkeus/runs/`.

| Argument | Meaning |
|---|---|
| `name` | The baseline's name, such as `onboarding-hero`. |

| Flag | Default | Meaning |
|---|---|---|
| `--update` | | The change is intended: overwrite the baseline. |
| `--pixels` | | Also compare a screenshot. Needs a simulator. |
| `--tolerance <ratio>` | `0.001` | The fraction of pixels allowed to differ. |
| `--no-freeze` | | Do not pin the status bar before the screenshot. |

### `lynkeus case run`

```bash
lynkeus case run [files]… [--on <targets>] [--bundle <dir>] [--host] [--host-heap <percent>] [--once] [--continue] [--seen <dir>] [--report <file>] [--events <dir>] [--out <dir>] [--no-app-events] [--screenshots] [--settle <ms>] [--frames-on-change] [--still <ms>] [--frames <avif|png>] [--video] [--traces] [--traces-port <port>] [--push] [--no-push] [--project <name>] [--video-fps <n>] [--video-scale <n>] [--video-touches] [--flakes <file>] [--prepared <dir>] [--budget <s>] [--left] [--jobs <n>] [--ports <list>] [--host-command <command>] [--keep-hosts] [--fresh-hosts] [--host-timeout <ms>] [--in-order] [--ahead <n>] [--idle <share>] [--dry-run] [--brief] [--verbose] [--progress <json|none>]
```

Runs cases: the setup through fixtures, the steps against the app, and the evidence when one fails. The file format is in the [Case format reference](/reference/case-format/).

Without files, it runs every case in `cases.dir`. A directory stands for every case under it. A failed case runs once more before it counts as failed, unless `--once`. The command exits with 1 when any case failed. A case that cannot run on this host is not a failure.

| Argument | Meaning |
|---|---|
| `files` | Optional. The case files, or their ids, or folders: a folder stands for every case under it. Without them, every `.md` under `cases.dir`. `README.md`, `FORMAT.md` and `CATALOG.md` are never taken for cases. |

| Flag | Default | Meaning |
|---|---|---|
| `--on <targets>` | | Run the cases on several targets at the same time. `targets` runs each case on the targets the project declared (`cases.targets`, or the case's own `targets:`); a declared target this machine does not have makes the check incomplete and fails the run. `all` runs every target this machine has, and one it does not have is named with the reason without failing the run. Or name them, separated by commas: `headless`, `fastsim:ios`, `fastsim:android`, `ios` (the app on the iOS Simulator), `android` (the app on the Android emulator or a phone), `fastsim` (the last bundle, either platform). The iOS and Android apps share the driver port, each on its own connection, and take turns: `ios` runs, then `android` (the run says so); host targets run beside them. `simulator` (also `emulator`, `device`) is whichever device app is attached. The answer is one line per case per target; a case that fails on any target that ran fails the run. Cannot be combined with `--host`, `--host-command` or `--keep-hosts`. See [Where a case must pass](/guides/writing-cases/#where-a-case-must-pass). |
| `--bundle <dir>` | the last bundle under `.lynkeus` of the target's platform | With `--on` and a FastSim target: the folder `fastsim-bundle` made. |
| `--host` | | Start `lynkeus headless start` for the run and stop it afterwards. If the host dies during a case, or its app stops answering, it is started again before the next case. See [Hosts that die](#hosts-that-die). |
| `--host-heap <percent>` | `60` | With `--host` or `--keep-hosts`: before each case, ask the host how full its heap is, and start it again when it is past this percent of its limit. |
| `--once` | | No second chance for a case that fails. |
| `--seed <text>` | `launch.seed`, then `LYNKEUS_SEED` | Makes `{{random.letters}}` and `{{random.digits}}` repeat from run to run, and tells a host the run starts. See [Launch facts](#launch-facts). |
| `--locale <tag>` | `launch.locale`, then `LYNKEUS_LOCALE` | The language tag a host the run starts launches with, such as `fr-FR`. |
| `--time-zone <zone>` | `launch.timeZone`, then `LYNKEUS_TIME_ZONE` | The IANA time zone a host the run starts launches with, such as `Europe/Madrid`. |
| `--epoch <iso>` | `launch.epoch`, then `LYNKEUS_EPOCH` | The instant the app's clock starts at on a host the run starts, as ISO 8601 or milliseconds since 1970. |
| `--continue` | | Keep running a case's steps after one fails. A failed setup still stops the case. |
| `--seen <dir>` | `.lynkeus/seen` | Where to write `<case id>.json` with the screens each passing case went through and the screen after each step. [`case coverage`](#lynkeus-case-coverage) and [`case new`](#lynkeus-case-new) read it. |
| `--report <file>` | | Append one JSON line per case to this file. |
| `--events <dir>` | | Keep what the app told its analytics, per case, as `<dir>/<case id>/events.jsonl`. |
| `--out <dir>` | | Write the run as a directory a report can read: `run.json` and `cases.jsonl`, one line per attempt, and `progress.ndjson`. |
| `--no-app-events` | | With `--out`: leave the app's own event list unread. Reading it can turn on the app's tracking debug, which may draw on the screen, and frames that two runs compare should not have it. |
| `--screenshots` | | With `--out`: a frame of the screen after every app step. |
| `--settle <ms>` | `150` | With `--screenshots`: how long the screen must stay still before a frame is taken. Use 700 for frames that two runs are compared by. Over MCP, `case_run` takes `settle`, `still` and `frames` too. |
| `--frames-on-change` | | With `--screenshots`: a step that only looks (`app.see`, `app.wait`) on an unchanged screen shares the last frame. Frames are the slow part of a run on a Simulator or emulator; a run that spends much of its time on them says so, and one that repeats cases already run there suggests headless or Lynkeus FastSim for iterating, keeping the device for the final check. |
| `--keep-frames <dir>` | | With `--screenshots`: keep each passing case's frames here, to compare a later failure with. |
| `--base-frames <dir>` | | With `--out`: put the frame kept there of a failed step beside it in the run. |
| `--still <ms>` | | With `--screenshots`, on a simulator or an emulator: take each frame again until two in a row match, this many ms apart. For a native transition the agent cannot see. |
| `--frames <avif\|png>` | `avif` | With `--screenshots`: `avif` is about a fifth of a PNG's bytes where the host writes it (Lynkeus FastSim), and a few percent where the CLI encodes a simulator's or an emulator's PNG again, at most 804 px wide (twice an iPhone's points). `png` is exact, and only for frames that two runs compare pixel for pixel. |
| `--video` | | With `--out`: film each case. A host that offers a `record` command (it names it in `hello`) films it; a Simulator is filmed with `xcrun simctl io recordVideo` and an emulator or Android phone with `adb shell screenrecord` (3 minutes at most), pulled when the case ends. The built-in headless host draws nothing, so a run there keeps no film. A host on another machine films there, and the CLI fetches the film. Each step says at what second it began. With ffmpeg installed, each film is then encoded again as H.264 at most 804 px wide, kept only when smaller (a Simulator film comes out at about a tenth). |
| `--traces` | | Listen for the backend's OpenTelemetry traces (OTLP over HTTP) and keep, under each step, what the backend did for it. Point the backend's `OTEL_EXPORTER_OTLP_ENDPOINT` at `http://localhost:<traces-port>`. |
| `--traces-port <port>` | `4318` | Where `--traces` listens. |
| `--push` | | With `--out`: upload the run to the report service and print the report's address. The report is made when the run starts and fills case by case, so the address works from the first case. On by itself with `report.push.caseRun`; then `--out` defaults to a folder under `.lynkeus/runs/push/`. An upload that fails, or a missing key, leaves the results and the exit code as the cases made them, and a line says how to retry. See [Reports](/guides/reports/). |
| `--no-push` | | Do not upload this run, whatever `report.push` says. |
| `--project <name>` | `report.project`, else the app's folder name | The project the run is filed under when it is uploaded. |
| `--video-fps <n>` | `30` | Frames per second of the film. |
| `--video-scale <n>` | | Pixels per point of the film, where the host can choose one. FastSim takes 1 to 3 and uses 2 unless told. |
| `--video-touches` | | With `--video`: keep where each step tapped or swiped, for the report to mark it over the film. |
| `--flakes <file>` | `.lynkeus/flakes.json` | The ledger of how each case did across runs. |
| `--prepared <dir>` | | Where `case prepare` leaves setups made ahead. A case found there skips its setup. |
| `--jobs <n>` | `1` | How many cases run at once, each on its own host. |
| `--ports <list>` | free ports | The driver port of each job, comma-separated: where its host dials in. With `--on`, one per job on each host target. |
| `--host-command <command>` | | A command that starts a fresh host for every case; Lynkeus stops it afterwards. `{port}` is replaced by the port the host must dial, `{job}` by the job's number, `{lynkeus}` by this same CLI (so `LYNKEUS_PORT={port} {lynkeus} headless start` works where the project does not install `lynkeus`, as under `npx -y lynkeus@…`), and `{seed}`, `{locale}`, `{time-zone}` and `{epoch}` by the run's [launch facts](#launch-facts) (empty when the run sets none). |
| `--keep-hosts` | | With `--host-command`: start each job's host once and keep it for that job's cases, instead of a fresh host per case. It is started again before a case when it exited, its app stopped answering, or its heap is past `--host-heap`. A case that failed because its host died says so. A FastSim host (`fastsim-run`) is started for every case anyway, since nothing would reset the app a kept one holds. |
| `--fresh-hosts` | | Start a headless host for every case instead of keeping one per job and resetting it between cases, as `--host` and `--on headless` do. Slower, but nothing the app keeps in module scope (a store, a cache, a flag set at import) carries over to the next case. A run whose case failed on a kept host after another case ran there says so and names this flag. |
| `--host-timeout <ms>` | `600000` | How long a host this run starts may take to attach, kept or started for a case (a headless host builds the app first, which is the slow part). One that doesn't attach in time ends its job, and the cases left are not run. |
| `--in-order` | | With `--jobs`: take the cases in the order given, not the longest first. |
| `--ahead <n>` | `0` | Make up to this many setups ahead of their cases while others run. `0` makes none. |
| `--idle <share>` | `0.25` | With `--ahead`: start a setup only while this share of the CPU is idle. |
| `--dry-run` | | Parse the cases and list their steps without running them. Nothing is written. |
| `--brief` | | With `--on`: only the cases that did not pass (or passed on a retry), each target's count, and each target's notes cut to their first line, a long one to its first clause, and under each failure the first line of the screen it stopped on. For a suite on several targets, where thirty green lines say nothing. With or without it, a note that several targets give word for word (a library's warning) is said once, for all of them. |
| `--verbose` | | Print a failed case whole: its full error, the whole screen at the failure and every request. Without it the screen is cut to what a check can name (rows of a list counted, testIDs and controls first), only requests that failed, never answered or were mocked are listed, and a notice the last run in the same process gave word for word is one line. `cases.jsonl`, `--report` and `--json` always keep everything. |
| `--budget <s>` | | Stop the run after this many seconds, as `case stop` does: no case starts after it, and the answer names the cases it didn't reach. Over MCP it is 1500 unless the caller passes another value; `0` means no limit. |
| `--left` | | Run only the cases that the last stopped run did not reach, each on the targets it was left out of. A run counts as stopped when its budget ran out, or after `case stop` or Ctrl-C. When several stopped runs left cases, or the run belongs to another Lynkeus process still running, nothing runs until you name the files or folder to finish; the answer lists each run and what it left. |
| `--progress <json\|none>` | | How the run says where it is, besides `progress.ndjson`. `json` prints one event per line on stdout, and the summary then goes to stderr. `none` leaves out the live status line. See [Progress](#progress). |
| `--leave-open` | | Leave the app of the case open where the case ends, for a person to look at and use. One case, one job. No teardown runs and the case's mocks stay in force. On a Mac, Lynkeus FastSim shows the app in a window. `lynkeus case close` closes it, and so does the next `--leave-open`. |
| `--shot <file\|dir>` | | Keep a picture of the screen each case ends on, taken before its teardown. A `.png` path for one case; a folder otherwise, with one `<id>.png` per case. The answer says where each picture is. |
| `--pace <ms>` | none | Wait this long after each step of the app, so a person can follow the case. Without it nothing waits. |
| `--no-backend` | | Do not start the backend that `backend` declares when it does not answer. |

With `--on targets`, a case whose `targets:` leave out one of the run's targets is skipped there, not run. Skipped cases are not part of a target's count: its line reads `12/14 passed, 3 skipped (not among their targets, out of the count)`, and `run.json` keeps them apart under `totals.skipped` and `skipped`, each with the reason. The local `report.html` shows the number too.

A notice that comes back unchanged run after run (a native HTTP client the app depends on, an event a case stopped sending) is said in full once. Later runs give it as one line that says it was said before, and group the event changes they already reported. `--verbose` repeats them in full. Lynkeus keeps what it has said in `.lynkeus/notices.json`; delete that file to hear everything again. Within one session (an MCP server, a CLI session) the native values list, the offline hosts and the reasons of failures are said in full once, `--verbose` or not.

`--screenshots`, `--video` and `--push` all need `--out`. When `--ports` is given, it must name at least one port per job. When `--host-command` starts a [Lynkeus FastSim](/guides/fastsim/) `fastsim-run` on a bundle older than the app's code, the bundle is made again with the `fastsim-bundle` beside it before any host starts; if that cannot be done, the run exits 1 with the command to run. A case with `exclusive: true` in its frontmatter runs alone under `--jobs`: it waits for the cases in flight to end, no other case starts until it has ended, and its setup is never made ahead. A case waiting to run alone goes before the cases that were asked for after it, and the run prints `… <id> runs alone: waiting for the cases in flight to end`.

```bash
lynkeus case run cases/gift.md --host
lynkeus case run --out run --screenshots --video --push
lynkeus case run --jobs 2 --ports 8123,8124 --host-command 'LYNKEUS_PORT={port} {lynkeus} headless start'
```

#### Progress

A long run says where it is, in three places.

- **`progress.ndjson`.** The run writes one JSON object per line as it goes, in the `--out` directory, or in `.lynkeus/last-run.progress.ndjson` when there is none. The first event, `run-start`, names every case in the order the jobs take them, with how long each took when it last passed. Then each case has a `case-start` (its job, attempt and host) and a `case-end` (its result and time), each step has a `step` event with its place in the case, and `run-end` says how it ended. A `report` event carries the report's address when `--push` made one. A step event also carries `heading`, the numbered section the step is in (`# 3 A wrong PIN` in the case: see [Sections](/reference/case-format/#sections)).
- **A status line.** In a terminal, the run keeps one line under its output: cases done and failed, the time spent and the time left, and what each job is running and in which section. The time left comes from how long each case took when it last passed, else from the cases this run has finished. The line is left out when stderr is not a terminal, when `CI` is set, and with `--progress json` or `--progress none`.
- **`--progress json`.** The same events, one per line, on stdout. The run's summary goes to stderr instead, so a program reads stdout as events alone.

[`lynkeus case status`](#lynkeus-case-status) reads the file from any terminal. Over MCP, [`case_run`](/guides/ai-agents/) sends progress notifications to a client that passes a progress token.

#### Hosts that die

A host that runs out of memory or crashes in the middle of a case takes the app with it, and every case after it would fail with `No app attached`. With `--host`, or with `--host-command` and `--keep-hosts` (one host per job), the run asks before each case whether the host is still there, and starts it again when it is not. The case that lost the host still fails, and its reasons say how the host ended, with its last words and the path of its log. A host started again writes a log of its own (`lynkeus-headless-<pid>-2.log` in the temporary folder, the first being `lynkeus-headless-<pid>.log`), so the one that died keeps what explains it.

Before each case the run also asks the host how full its heap is, and writes one line (`host: heap 1240 MB of 4096 MB`). Past `--host-heap` percent of the limit, it starts the host again, so a case does not begin on a host about to run out. `lynkeus call memory` gives the same reading by hand.

#### Launch facts

A run can pin four facts the app would otherwise take from the machine it runs on: a `seed` for random values, the `locale`, the `time zone`, and the `epoch`, the instant the app's clock starts at. Each one comes from its flag, else from `launch` in [`lynkeus.config.json`](/reference/configuration/#launch), else from its environment variable. A value that cannot be used (`--time-zone Mars/Base`) stops the run before it starts, with exit code `2`.

What each host does with them:

| Host | seed | locale | time zone | epoch |
|---|---|---|---|---|
| Headless (`--host`) | `Math.random` repeats from the same place at launch and after each case | `react-native-localize` answers it | the host process runs in it (`TZ`) | `Date` starts there and runs on; `lynkeus clock --reset` returns to it |
| `--host-command` | passed in the environment and in `{seed}` | `{locale}` | `{time-zone}` | `{epoch}` |
| Lynkeus FastSim (`--on fastsim:*`, a `fastsim-run` host command) | as `--host-command` | applied at launch | as `--host-command` | as `--host-command` |
| Simulator or emulator, attached | the cases' own `{{random.*}}` values only; the app's `Math.random` is its own, so `seed` is listed as unsupported | not applied | not applied | not applied |

A host started with `--host-command` receives `LYNKEUS_SEED`, `LYNKEUS_LOCALE`, `LYNKEUS_TIME_ZONE` (and `TZ`) and `LYNKEUS_EPOCH` in its environment, and the placeholders in the command. [Lynkeus FastSim](/guides/fastsim/) reads them as its defaults. A simulator or emulator that is only attached keeps the Mac's time zone and clock, and the run lists the facts it could not pass on under `launch.unsupported` in `run.json`. It says so on stderr only for the facts its own flags asked for: `launch` in the configuration is what hosts start with, and is not repeated as a warning on every device run. A run without the flags and without `launch` records nothing.

A case can set its own clock with `launch` in its frontmatter (a time of day, or an instant), which replaces the run's epoch for that case alone: see [A case's own clock](/reference/case-format/#a-cases-own-clock).

```bash
lynkeus case run --host --out run --seed 1 --locale fr-FR --time-zone Europe/Paris --epoch 2026-03-01T09:00:00Z
```

### `lynkeus evidence`

```bash
lynkeus evidence [files]… [--on <targets>] [--host] [--out <dir>] [--no-video] [--video-touches] [--push] [--no-push] [--jobs <n>] [--budget <s>] [--fresh-hosts]
```

Runs cases with everything a person reviews (a frame after every step, a film of each case and `report.html`) and answers only what points at it:

- the path of each `report.html`, one per target with `--on`;
- one line per case with its result on each target, and for a failure, the target, the step and the first line of its error; a case that passed only on its second attempt reads `✅ (2nd attempt)` on that target, followed by how the first try failed;
- when the run ended before every case ran (its budget ran out, `case stop`, or it could not go on), the line that says so, each target's count with how many cases did not run, and the cases left out;
- the frames that look wrong: an action (`app.press`, `app.type`, `app.swipe`, `app.back`, `app.nav`, `app.deeplink`) whose frame is identical to the step before's, which means it changed nothing on screen; an action whose frame was taken while the app's screen still read as it did before the step. On a simulator or emulator a tap reaches the app's JavaScript a moment after it lands, so an action's frame first waits up to a second for the screen to change, and a render that came before the tap (an earlier step's, arriving late) does not count as the action's. A frame still unchanged after that second is named: the action changed nothing the app lists, or its effect came later. On a screen where something changes by itself, such as a balance that ticks, a text that keeps changing between reads after the action is left out of that comparison, and so are the parts of the picture that move between the frame and one more taken 300 ms later; a press lost on such a screen is named with what was left out (`apart from 1 text(s) that change by themselves`). A text the action changed and that then stands still still counts as a change. Then a frame taken while the app was inactive or in the background on a Simulator or emulator, which shows a system view or another app instead of the app, or while a view the app did not draw was in front of an active app (iOS's Save Password sheet); and a frame a host took while its screen still moved. Before each frame, a host that keeps its own clock (Lynkeus FastSim) is asked to wait until its screen stands still, at most 1.5 s on its clock, which costs no real time: the tree can be settled while a keyboard inset or a layout animation is still being drawn. A frame whose screen never stood still is named here. And for a case run on two targets, the first step whose screen sits lower on one than on the other, as if a band such as a navigation header is drawn on one and not the other (between two platforms, only a band as tall as a header counts).

It is `case run --out <dir> --screenshots --video` underneath, on the targets `--on` names (as in [`case run`](#lynkeus-case-run)), on the attached app, or headless with `--host`. The run goes to `.lynkeus/runs/evidence/<time>` unless `--out` says otherwise, and the run's whole answer is kept as `answer.txt` there. Each case also gets a contact sheet, `<case>/contact.jpg`: its frames downscaled and numbered by step, small enough for an agent to read instead of the frames (needs `sharp`, installed by default where it builds). A case that ran again keeps each attempt in its own folder, the retry's in `<case>.2/`, each with its own contact sheet and film, so the first attempt's frames are not filed under the retry. `answer.txt` holds every flagged frame, of every attempt, where the answer shows only the first few; the count of flagged frames in the answer is over every attempt too.

Cases run one at a time unless `--jobs <n>` runs them side by side, as `case run --jobs` does: each on a host of its own, so it needs `--on` with a FastSim or headless target, or `--host`. A Simulator or emulator in `--on` still runs one case at a time. A frame after every step and a film load the host more than a plain `case run`: a step whose wait barely passes there (a press right after a sign-in, a backend call close to its `timeoutMs`) can fail under evidence. Give such a step room (a longer `timeoutMs`, an `app.wait` for what it needs) rather than reading the failure as the app's.

| Flag | Meaning |
|---|---|
| `--on <targets>` | As `case run --on`. Without it, the attached app. |
| `--host` | Host the app in Node for the run. Not with `--on`. |
| `--out <dir>` | Where the run goes. |
| `--no-video` | Frames only, no film. |
| `--video-touches` | As `case run --video-touches`: the hosted report marks where each step tapped or swiped over the film. |
| `--push` | Upload the run to the reports service and print its address. On by itself with `report.push.evidence`. |
| `--no-push` | Do not upload, whatever `report.push` says. |
| `--jobs <n>` | Cases at once, each on its own host. With `--on` or `--host`. |
| `--budget <s>` | As `case run --budget`: stop after this many seconds and name the cases left out. Over MCP, 1500 unless given; `0` for no limit. |
| `--fresh-hosts` | As `case run --fresh-hosts`: a headless host for every case. |

### `lynkeus case close`

```bash
lynkeus case close
```

Closes the app that `case run --leave-open` left open. With nothing to close it says so and exits with 0.

### `lynkeus case status`

```bash
lynkeus case status [dir]
```

Says where a run of cases is: how many are done, what each job is running and in which section, the failures so far and the time left.

It reads `progress.ndjson`, which `case run` writes as it goes. It works while the run goes on, from another terminal, and after it ends. A run whose process is gone without finishing says so. The time left comes from how long each case took when it last passed, else from the cases the run has finished.

| Argument | Meaning |
|---|---|
| `dir` | Optional. The run directory (the `--out` of `case run`), or its `progress.ndjson`. Without it, the last run of this project. |

With `--json`, it prints the same as an object: `state` (`running`, `finished` or `stopped`), the counts, `failures`, `running` (each job's case and step), `etaMs` and the report's address.

```bash
lynkeus case run --out run &
lynkeus case status run
```

Without any run to read, it prints `no run here yet` and exits with 1. Over MCP it is the `case_status` tool.

### `lynkeus case stop`

```bash
lynkeus case stop [dir]
```

Stops a run of cases that is going. No step starts after the current one, the hosts the run started stop, and its ports are free again. The run ends with what it ran, and `case status` says it was stopped. To run the cases it did not reach, use [`case run --left`](#lynkeus-case-run).

Without a directory, it stops every run of this MCP server or session, or else the last run of the project, whichever process started it. A run in another process notices within a second, and the command waits until it does. Over MCP it is the `case_stop` tool.

| Argument | Meaning |
|---|---|
| `dir` | Optional. The run directory (the `--out` of `case run`), or its `progress.ndjson`. |

### `lynkeus case prepare`

```bash
lynkeus case prepare [files]… [--prepared <dir>] [--jobs <n>] [--ahead <n>] [--idle <share>]
```

Runs the setup of cases ahead of them, so each case starts at its first step.

It is for a suite that starts `case run --prepared <dir>` once per case. Start `case prepare` first, with the same cases in the order they will run, and leave it running. It runs every setup made only of the project's fixtures and leaves what each produced in the directory. A case that starts before its setup is ready runs its own setup, and `case prepare` skips it. It tells the fixtures server that it works ahead (`lynkeus.ahead`), so the server can give it a lower priority.

| Argument | Meaning |
|---|---|
| `files` | Optional. The case files, in the order they will run. Without them, every `.md` under `cases.dir`. |

| Flag | Default | Meaning |
|---|---|---|
| `--prepared <dir>` | `.lynkeus/prepared` | Where to leave the setups. The directory is emptied first. |
| `--jobs <n>` | `1` | How many setups are made at once. |
| `--ahead <n>` | `4` | At most this many setups kept ready and not yet taken. |
| `--idle <share>` | `0.25` | Start a setup only while at least this share of the CPU is idle (0 to 1). |

### `lynkeus case init`

```bash
lynkeus case init [--force]
```

Writes an example case (`example.md`), the reference of the format (`README.md`) and a fixtures server to start from (`fixtures.mjs`) into the cases folder, and adds a `cases` section to `lynkeus.config.json`.

| Flag | Meaning |
|---|---|
| `--force` | Overwrite what is there. |

### `lynkeus case coverage`

```bash
lynkeus case coverage [--route <Route>] [--seen <dir>]
```

Says which of the app's screens the cases walk to, which they only jump to, which none touches, and which screens a case names that the app no longer has.

A screen counts as touched when a case goes to it (`app.nav`), waits for it (`app.wait`), checks it (`app.see: { route }`), or went through it on its last passing run (kept by `case run` in `.lynkeus/seen`). A run on a target the case does not have to pass on (headless, when [`cases.targets`](/reference/configuration/) or the case's `targets:` names only others) counts for nothing here, passed or failed, and the answer says how many cases have passed only there. A case whose last run failed counts only what it reached before the step it failed at: a screen it names only from that step on (a wait that timed out) was never reached, is not counted, and is listed apart with the case. The screens come from the route graph, which is built or rebuilt first when it is missing or older than the source.

The figure it leads with is the screens walked to: reached after something a person does, such as a press, a swipe, typing, back, the app starting or a sign-in macro. It reads that from the steps and from the screen after each step of the last passing run. A screen that every case reaches only as the target of `app.nav`, with only looks after it, is jumped to. It gets a line of its own and `jumped` in `--json` (beside `walked`), because opening a screen directly shows that it renders, not that a person can get there. An `app.nav` to the screen where a flow begins is fine: the screens that the presses after it reach are walked.

The figure is out of the screens a person can reach. A screen nothing opens is left out of it and listed with the evidence: dead when no navigation call, deep link, tab or drawer item opens it and no run went there; dev-only when the navigator registers it only in a development build (under `__DEV__` or an environment check) or only a development-only branch opens it; dev-menu when only an item of React Native's dev menu does. If the app also navigates to routes it computes at runtime (a push payload, say), the output says where, since one of those may open a screen listed as dead. [`cases.coverage`](/reference/configuration/#casescoverage) counts a route back (`include`) or leaves one out with a reason (`exclude`). `--json` has `figure`, `unreachable` and `excluded`. The route graph learned this in format 3, so an older one is rebuilt first.

When three or more case files open their setup or their steps with the same app steps (two or more, the same but for key order, spacing and `timeoutMs`), it ends with one hint: the cases, how many steps, and the entry to put under `cases.macros` so each case calls them in one step. The macro is named after what the steps do (the last press that signs in, signs up or creates something, else the screen they stop on), and an alias each case makes in its own setup is passed as a parameter of the same name (`- app.signIn: { u: u }`, with `{{param.u.email}}` in the steps). If a declared macro already has those steps, the hint names it. Without such a repetition there is no hint.

Under 80 % walked, it ends with what to walk next, cheapest first, in place of the plain lists. Each line groups the untouched and jumped screens one, two or three presses from the same walked screen (with no case yet, from `cases.start` or the first screen), as the route graph and the edges `crawl` recorded know the way, and names the macro that lands on that screen. Then, under `walk it:`, it gives for each one the presses that walk there from a walked screen, as [`map plan --to <Route>`](#lynkeus-map-plan) gives them. It never writes a case. The screens no known way reaches come last: `crawl` from a covered screen finds their presses, and those that need data or a backend state you cannot produce are the ones to report. The last line says that `smoke` opens every screen in one run, when the only question is whether each one opens. `--json` has the same under `next`. After it, the screens that seem to sit behind a backend state: for each, the request of the last runs (the newest `smoke` run, or the steps of the newest case runs) that answered an error or nothing to show, such as `[]` or an object whose lists are all empty, on the screen itself or on a screen whose file opens it, and the fixture commands whose name, summary or `produces` share the rarer words of the screen, its files and that request. Those fixtures are a guess for you to check with `fixtures describe`; `--json` has them under `needs`. A list cut short in the text ends with how many more there are and where to read them all: `--json`, or `json: true` to the `case_coverage` tool, which answers the same object over MCP.

| Flag | Default | Meaning |
|---|---|---|
| `--route <Route>` | | Only this screen: the cases that touch it. |
| `--seen <dir>` | `.lynkeus/seen` | Where `case run` kept the screens of passing cases. |

### `lynkeus case impact`

```bash
lynkeus case impact [--base <ref>] [--depth <n>] [--seen <dir>] [--files]
```

Lists the cases a branch's changes reach, so that you can run only those, and the reached screens that no case covers.

It takes the screens that the diff against `--base` touches or imports, as [`map check`](#lynkeus-map-check) finds them, and crosses them with what each case covers, as [`case coverage`](#lynkeus-case-coverage) finds it.

A changed string table (a file of object literals of strings, lists of strings in them included, such as the app's translations) reaches only the cases whose steps (or the macros they call) name a changed text, old or new, or a testID written on the element that shows a changed key. A step names a text when it looks for it on screen (`app.see`, `app.wait`, `app.press`, `app.swipe`, or the `target` of `app.type`) as the whole text or inside a longer one, or asks for part of it with `contains: true`. A push's `title`, a mock's body or what `app.type` types is data the case hands the app, so "Reward" sent as a push title does not reach a changed "Rewards earned". The other cases on the screens that show it are not listed; a screen showing it that no such case is on is listed as reached and touched by no case. A key counts as named when a file writes it whole (`t('screens.profile.title')`, `t('screens:profile.title')`), or writes the rest of it under a namespace or key prefix the same file binds: `useTranslation('screens.profile')`, `withTranslation('screens')` or `{ keyPrefix: 'profile' }`, then `t('title')`. When a changed key is not named anywhere, whole or under such a prefix, or the file holds a value that is not a string (a number, a computed value), every importer counts and a line says why. A file whose change is only testIDs, accessibility labels, comments or formatting reaches no screen; it reaches the cases whose steps (or macros) name a changed testID, old or new, or a changed label's text. `map check`, `map impact` and `ci --affected` narrow string tables and testIDs the same way. Under a case listed for a changed text, a line names another key of the same table that holds exactly that text and is shown on the same screen (named in a file that also shows the changed key): `another key on this screen shows the same text: books.again`. The case may then pass whatever the changed key says.

When git cannot make the diff (a `--base` that is not a ref in the checkout, or a shallow checkout that does not hold where the branch left its base), `case impact`, `map check` and `ci --affected` fail with exit code 1 and say why: git's own message, then the fix (`git fetch origin <branch>`, `git fetch --unshallow`, or `fetch-depth: 0` in `actions/checkout`). Over MCP, `case_impact` answers with that error. They never report that nothing changed, which would pass a branch nobody tested.

A file whose only change is what `lynkeus init` writes into the app (the agent's mount in the entry, Metro's `blockList` for `.lynkeus`, the Babel token plugin) is not counted, and a line names it: before, an uncommitted mount in `index.js` made every case "affected". `map check` and `ci --affected` leave such files out too. A file with a change of its own beside the setup still counts.

Cases the diff edits itself run too, whatever screens they cover: case files changed or new, cases calling a macro whose steps changed in `lynkeus.config.json`, and every case when that file changes what they run with (`launch`, `apiUrl`, `entry`, `cases.targets`, `cases.nativeMocks`, `cases.fixtures`, `cases.interruptions` and the like) or a fixtures server or headless entry does. Reports-only settings (`report`, `ci`, `device`) change nothing. `lynkeus ci --affected` does the same.

When the change reaches any screen, a case with no record in `--seen`, or one that kept no screen (it never passed here, or the checkout is fresh), is listed too, as `no record of the screens it passes`: a case can reach a screen by pressing, which its source does not say. `ci --affected` does the same.

Only the steps that act on the app or call a macro count as naming a text: `app.*` steps and macros. The arguments of a setup fixture (`create_card: { card_type: virtual }`) are data for the backend, so a changed title that contains `virtual` does not reach that case. Each case listed for a string table says why: the text, the file it changed in, and the step that names it with that step's words, so a false match is easy to spot.

| Flag | Default | Meaning |
|---|---|---|
| `--base <ref>` | `main` | The git ref to diff against. |
| `--depth <n>` | `4` | How many imports away a change still reaches a screen. |
| `--seen <dir>` | `.lynkeus/seen` | Where `case run` kept the screens of passing cases. |
| `--files` | | Print only the case files, one per line. |

```bash
lynkeus case run $(lynkeus case impact --files)
```

### `lynkeus case new`

```bash
lynkeus case new <id> [--to <Route>] [--from <Route>] [--title <text>] [--write]
```

Drafts a case for a screen, for you to finish. It prints:

- the frontmatter, with the questions a reader needs answered;
- one comment naming the fixtures the project's server offers (from `lynkeus.describe`), because what state the case needs is your call; none while the server is still the example `case init` wrote;
- the way to the screen. When an existing case reaches it, that case's way, under a comment that names the case: its setup and its steps up to the screen, or with `--from` only the steps after that screen. A case reaches the screen when its last passing run was on it after a step (`.lynkeus/seen`), or when a step goes to it, waits for it or checks it. The shortest way wins. Otherwise, the presses from `--from` as [`map plan`](#lynkeus-map-plan) knows them (without a known way, an `app.nav` and a hint to run `lynkeus crawl --to`). Without `--from`, a project macro that can start from anywhere (its first step is an app command, a relaunch, a jump or a fixture) and lands on the screen, or on one with no more presses left than the whole way, is used instead, with the presses from where it lands. A testID the source no longer writes is never drafted: an edge or a case way that names one is left out. Waits are written `app.wait: { target: <Route>, timeoutMs }`, and a layer that opens `app.see: { layer: true }`;
- the checks left to write.

| Argument | Meaning |
|---|---|
| `id` | The case id, which is also its file name: lower case letters, digits, dots, dashes and underscores. |

| Flag | Default | Meaning |
|---|---|---|
| `--to <Route>` | | Required. The screen the case is about. It must be in the route graph, which is built or rebuilt first when it is missing or older than the source. |
| `--from <Route>` | `cases.start` | Where the case begins. Without either, the screen an attached app shows (in a session or over MCP), else the first screen the navigator declares; a comment in the draft says which. |
| `--title <text>` | | What a person can do there, as the report will title it. |
| `--write` | | Save it as `<cases dir>/<id>.md` instead of printing it. It never overwrites a file that is there. |

### `lynkeus case here`

```bash
lynkeus case here <id> [--title <text>] [--write] [--host]
```

Drafts a case from the screen the app shows now, with checks that pass as it is. It reads the attached app's screen and writes a case that goes there the way `case new` drafts it: the steps of a case that reaches that screen, sign-in included, else the route map's presses from `cases.start`, else `app.nav` to its route with a note that a jump works only where the route is mounted (a signed-in screen cannot be jumped to from a signed-out app). Then it sees up to three things on it, `testID`s first and then texts. Use it for a project's first case that runs green at once, or as the start of one for a screen.

| Argument | Meaning |
|---|---|
| `id` | The case id, which is also its file name: lower case letters, digits, dots, dashes and underscores. |

| Flag | Meaning |
|---|---|
| `--title <text>` | What the case shows, as the report will title it. |
| `--write` | Save it as `<cases dir>/<id>.md` instead of printing it. It never overwrites a file that is there. |
| `--host` | Start `lynkeus headless start` for the read and stop it afterwards. |

```bash
lynkeus case here first-screen --host --write
lynkeus case run --host
```

### `lynkeus ci`

```bash
lynkeus ci [--affected] [--base <ref>] [--on-diff-error <fail|all>] [--jobs <n>] [--out <dir>] [--keep-up] [--dry-run] [--push] [--no-push]
```

Runs the suite the way a CI job does: it brings the backend up, runs the cases across N headless hosts, reports, and tears everything down. It runs `case run` with `--host-command` and `--keep-hosts`, so a host that dies takes one case with it, not every case after it. The exit code is the suite's.

It reads the `ci` section of `lynkeus.config.json` (see [CI configuration](/reference/configuration/#ci)): the commands that start and stop your backend, a URL to wait for, how many hosts to run and the command that starts one, whether to push, and more `case run` flags. Lynkeus knows no backend, so it runs only what you give it. The hosts' ports are the free ones from `LYNKEUS_PORT` or `port` in the configuration up (8123 unless told): a port another process listens on or another case run claims is passed over, and the run says so. Every host the run started is stopped when it ends, fails or gets SIGINT or SIGTERM, also when `case run` itself died. It always runs `case run` with `--jobs`, `--ports`, `--host-command`, `--keep-hosts`, `--out` and `--screenshots`. When `GITHUB_STEP_SUMMARY` is set, it appends the run's summary there. It also writes a pull request comment to `<out>/comment.md`: the failed cases with their step, screen and report link when the run was pushed.

| Flag | Default | Meaning |
|---|---|---|
| `--keep-base-frames` | | On the base branch: keep each passing case's frames in `.lynkeus/base-frames`, for a pull request's failure to be shown beside the same step there. |
| `--affected` | | Run only the cases that the changes against `--base` reach, as `case impact` finds them. It builds the route graph first if there is none. With no case to run, it says so and exits with 0. |
| `--base <ref>` | `origin/main` | The git ref `--affected` diffs against. |
| `--on-diff-error <fail\|all>` | `fail` | What `--affected` does when git cannot diff against `--base` (an unknown ref, a shallow checkout without the base): fail the job with git's message and the fix, or run every case. |
| `--jobs <n>` | `ci.hosts.count`, else `2` | How many hosts, and so how many cases at once. |
| `--out <dir>` | `lynkeus-run` | Where the run goes. |
| `--keep-up` | | Leave the backend up afterwards. The hosts end with the run. |
| `--dry-run` | | Say what it would do and run nothing. |
| `--push` | | Upload the runs. On by itself with `ci.push` or `report.push.ci`. |
| `--no-push` | | Upload nothing. |

An upload that fails is said in the job summary, with how to retry, and changes no exit code.

```bash
lynkeus ci --dry-run
lynkeus ci --affected --base origin/main
```

### `lynkeus ci setup`

```bash
lynkeus ci setup [--write] [--force]
```

Proposes how CI runs the cases on each pull request: the CI found (GitHub Actions; GitLab CI, CircleCI, Bitrise and EAS Workflows are told what applies), the package manager, the targets, the runner, about how long, the backend need and the secrets with the commands that set them. The time comes only from cases that passed on the CI targets here; the others are counted apart, and a warning says when fewer than half of a target's cases have passed there. Writes nothing without `--write`, and nothing at all when `cases.targets` names no target a CI job can start (it exits 1). See [Running on CI](/guides/ci/#let-ci-setup-write-the-workflow). Over MCP, the `ci_setup` tool.

| Flag | Meaning |
|---|---|
| `--write` | Write `.github/workflows/lynkeus.yml`. |
| `--force` | Overwrite it, or write it beside another workflow that runs Lynkeus. |
| `--base-frames` | Run the cases on pushes to the default branch too, so the comment shows a failure beside how that step looked there. One more job per merge. |

### `lynkeus fixtures describe`

```bash
lynkeus fixtures describe [--fresh] [--search <words>]
```

Lists what the project's fixtures server can do: each command, what it makes or reads, its parameters, the backend states it produces and an example. It is for whoever writes a case.

It starts the command that `cases.fixtures` names and asks `lynkeus.describe`. A server that answers with names only shows names, and a note that a `catalog` would describe them (see [Fixtures](/guides/fixtures/#describe-what-each-fixture-does)). What the server answered is kept in `.lynkeus` and shown for a day without starting the server again.

| Flag | Meaning |
|---|---|
| `--fresh` | Ask the server even when it described itself in the last day. |
| `--search <words>` | Only the commands whose name, summary, params or `produces` have one of these words, plural or singular alike, best match first. A command's exact name (`create_user`) finds that command. A word most commands hold, such as a `user` param nearly all of them take, counts only when nothing rarer is asked for. |

### `lynkeus fixtures check`

```bash
lynkeus fixtures check
```

Tells whether the project's fixtures server keeps the fixtures protocol. It starts the server, asks `lynkeus.describe` and checks the answer: a list of commands, no name twice, a protocol version this Lynkeus knows, and whether the server says it is up. It changes nothing in the backend. See [Fixtures](/guides/fixtures/).

### `lynkeus reports`

```bash
lynkeus reports <setup|list|history|flaky|push> [what] [--project <name>] [--all] [--events] [--push-on <list>] [--runs <n>]
```

One command for the reports service, and the `reports` tool over MCP.

| Action | What it does |
|---|---|
| `setup` | Writes `report` in `lynkeus.config.json` and makes an empty key file, `.lynkeus/reports.env`, that git ignores, then says where you make a key and paste it. A key file that is there is never written over. |
| `list` | As `report list`. |
| `history <case>` | As `report history`. |
| `flaky` | As `report flakes`. |
| `push <run dir>` | As `report push`. |

No argument takes the key and nothing prints it.

| Flag | Default | Meaning |
|---|---|---|
| `--project <name>` | `report.project`, else the app's folder name | The project. |
| `--all` | | `list`: the runs of every project of the organization. |
| `--events` | | `list`: under each run, the passing cases that stopped sending an event or met new errors. |
| `--push-on <list>` | what `report.push` has, else `evidence,ci` | `setup`: which runs upload by themselves: `case-run`, `evidence`, `ci`, comma-separated, or `none`. |
| `--runs <n>` | per action | `list`, `history`, `flaky`: how many runs to read. |

### `lynkeus cloud`

```bash
lynkeus cloud [tool] [--args <json>]
```

Asks the reports service (lynkeus.io) one of its MCP tools with the project's reports key (`LYNKEUS_REPORTS_KEY`, else `.lynkeus/reports.env`), which nothing prints. With no tool it lists the service's tools with their arguments: today `pass_rate_trend`, `case_durations`, `flaky_trend`, `events_and_errors`, `usage`, and the report readers (`list_runs`, `get_run`, `get_case`, `get_step`, `get_frame`, `case_history`, `flaky_cases`). With one, it calls it with `--args`, a JSON object, and prints its answer on one line; an image a tool answers is saved under `.lynkeus/cloud/` and its path printed. A tool that takes `project` gets `report.project` (else the app's folder name) unless the arguments name one; `"project": ""` asks about the whole organization. A tool the service adds appears with no new CLI. Exit code 1 when the service refuses the key or the tool fails, 2 for bad arguments or an unknown tool. Over MCP it is the `cloud` tool.

### `lynkeus report html`

```bash
lynkeus report html <dir> [--embed] [--embed-film] [--project <name>]
```

Writes `report.html` in a run's directory, from its `run.json` and `cases.jsonl`. It needs no service and no network. `case run --out` already writes it; use this command to write it again, or for a run an older version made. The frames and the film stay as files beside the page, so share the whole folder. [Reports](/guides/reports/) describes the page. Over MCP it is the `report_html` tool.

| Argument | Meaning |
|---|---|
| `dir` | The run directory that `case run --out` wrote. |

| Flag | Default | Meaning |
|---|---|---|
| `--embed` | | Put the frames inside the page, as they are stored. |
| `--embed-film` | | Put the film inside too. The page gets much larger. |
| `--project <name>` | the app's folder name | The project name the page shows. |

### `lynkeus report push`

```bash
lynkeus report push <dir> [--project <name>]
```

Uploads a run to the report service and prints the report's address. It uploads what `case run --out <dir>` wrote: the run, its cases, and every frame and film they name.

The service's address comes from `LYNKEUS_REPORTS_URL`, and the organization's key from `LYNKEUS_REPORTS_KEY` or `.lynkeus/reports.env`. The address must be HTTPS (loopback is allowed), the upload follows no redirects, and a symlink or hard link in the run folder that points outside it is refused. A film the organization's plan does not keep is left out, and the command says so.

| Argument | Meaning |
|---|---|
| `dir` | The run directory that `case run --out` wrote. A run on several targets (`--on`) wrote a folder per target in it: each goes up as a report of its own, its lines prefixed with the folder's name. |

| Flag | Default | Meaning |
|---|---|---|
| `--project <name>` | `report.project`, else the app's folder name | The project the run is filed under. |

### `lynkeus report list`

```bash
lynkeus report list [--limit <n>] [--project <name>] [--all] [--events]
```

Lists this project's reports, newest first. Each line shows when the run started (a service that does not keep that date gives when it was pushed), its project and target, how many cases passed, the report's address, and how many passing cases changed the events they send.

| Flag | Default | Meaning |
|---|---|---|
| `--limit <n>` | `20` | How many runs to list. At most 100. |
| `--project <name>` | `report.project`, else the app's folder name | Whose runs to list. |
| `--all` | off | Every project of the organization. |
| `--events` | off | Under each run, the passing cases that stopped sending an event or met new errors. |

### `lynkeus report plan`

```bash
lynkeus report plan [--upgrade] [--manage]
```

Shows the organization's plan. See the plans at https://lynkeus.io/pricing.

| Flag | Meaning |
|---|---|
| `--upgrade` | Print the address where an owner changes the plan. |
| `--manage` | Print the address where an owner manages billing. |

### `lynkeus report flakes`

```bash
lynkeus report flakes [--project <name>] [--runs <n>]
```

Lists the cases that do not always pass at the first try, across the project's last runs, the least reliable first. Each line shows the recent runs newest first (✓ passed, ↻ passed on a retry, ✗ failed) and the last report where the case went wrong. A case that failed its last three runs is reported as broken rather than flaky. Your organization's plan must include it.

| Flag | Default | Meaning |
|---|---|---|
| `--project <name>` | `report.project`, else the app's folder name | The project. |
| `--runs <n>` | `30` | How many of the latest runs to read. |

### `lynkeus report history`

```bash
lynkeus report history <case> [--project <name>] [--runs <n>]
```

Shows how one case came out in each of the project's last runs, newest first: ✓ passed, ↻ passed on a retry, ✗ failed, with how long it took, the branch and commit the run was made from, and the report to open. This is what tells a case that fails now and then from one a commit broke.

| Argument | Meaning |
|---|---|
| `case` | The case id. |

| Flag | Default | Meaning |
|---|---|---|
| `--project <name>` | `report.project`, else the app's folder name | The project. |
| `--runs <n>` | `50` | How many of the latest runs to read. |

### `lynkeus report prune`

```bash
lynkeus report prune [dir] [--older <age>] [--dry-run]
```

Deletes the run folders that `case run --out` left, when they ended more than a while ago. It looks at the folder given, or at each folder right under it, and deletes those that hold a run (`run.json` and `cases.jsonl`) older than `--older`. Nothing else is touched. Pushed reports stay on the service: this only frees the disk. It does not need a reports key.

| Argument | Meaning |
|---|---|
| `dir` | Optional. A run folder, or the folder that holds them. |

| Flag | Default | Meaning |
|---|---|---|
| `--older <age>` | `7d` | How old a run must be: `7d`, `12h` or `30m`. |
| `--dry-run` | | List what would go and delete nothing. |

```bash
lynkeus report prune runs --older 3d --dry-run
```

### `lynkeus relay`

```bash
lynkeus relay [--cloud <url>] [--backend <url>] [--prefix <path>] [--headers <list>] [--ttl <seconds>]
```

Lets an app that runs away from your machine reach a backend that listens only on loopback. It creates a short-lived session on the report service, opens one outbound WebSocket to it and forwards the app's requests to the backend. Nothing listens for inbound connections.

It needs `LYNKEUS_REPORTS_KEY` (or `LYNKEUS_CLOUD_KEY`). It prints `relay listening: <API_URL> (expires <time>)` on stderr, where `API_URL` is the address the app calls. It then stays in the foreground until Ctrl-C or until the session expires, and prints `relay closed`.

Which paths and request headers cross the relay is configurable. By default every path is forwarded with every request header except hop-by-hop ones; `--prefix` limits the paths to one prefix and `--headers` limits the headers to the ones it names.

| Flag | Default | Meaning |
|---|---|---|
| `--cloud <url>` | `LYNKEUS_REPORTS_URL`, else `https://lynkeus.io` | The relay service. TLS is required outside loopback. |
| `--backend <url>` | `http://127.0.0.1:3000` | The backend. HTTP(S) on `localhost`, `127.0.0.1` or `::1` only. |
| `--prefix <path>` | `/` | The path prefix forwarded. Requests outside it are refused. |
| `--headers <list>` | all but hop-by-hop | Comma-separated request headers to forward; the rest are dropped. |
| `--ttl <seconds>` | `900` | Session lifetime, at most `3600`. |

Exits with `2` when there is no key, and with `1` when the session cannot be created or the connection cannot open.

### `lynkeus login`

```bash
lynkeus login [--cloud <url>] [--no-browser]
```

Signs you in to lynkeus.io from a browser, so commands that need the service, such as [`lynkeus fastsim install`](#lynkeus-fastsim-install), work without an API key. It opens the service's sign-in page, where you sign in and pick the organization. The sign-in works for that organization only; to use another, run `lynkeus login` again and pick it. With `--no-browser`, or when no browser opens, it prints the address to open instead.

It saves the sign-in in `~/.config/lynkeus/credentials.json` (`XDG_CONFIG_HOME` moves the folder), readable only by you, and renews it as it expires. It prints which account and organization you signed in to, never the tokens. Commands use it when `LYNKEUS_CLOUD_KEY` is not set. Exits with `1` when the sign-in fails or is refused. It is not an MCP tool: a browser sign-in is a person's step.

| Flag | Default | Meaning |
|---|---|---|
| `--cloud <url>` | `https://lynkeus.io` | The service. HTTPS is required outside loopback. |
| `--no-browser` | | Print the sign-in address instead of opening it. |

### `lynkeus logout`

```bash
lynkeus logout [--cloud <url>]
```

Removes the saved sign-in for that service from this machine. It is not an MCP tool.

### `lynkeus fastsim install`

```bash
lynkeus fastsim install [--platform ios|android] [--version <version>] [--variant <name>] [--line <line>] [--cloud <url>] [--force] [--no-browser]
```

Installs Lynkeus FastSim, which runs the app without Xcode's simulator or an emulator, for one platform. Running FastSim on your own machines is enabled by Lynkeus for specific organizations on request (write to admin@lynkeus.io). It needs access to lynkeus.io and either `LYNKEUS_CLOUD_KEY` or a sign-in saved by [`lynkeus login`](#lynkeus-login). With neither, a person at a terminal is signed in first and the install goes on; scripts, CI and the MCP server never open a browser and exit with `2`. It prints the folder it installed into. Install each platform you test on its own. On Windows, run Lynkeus inside WSL2; Intel Macs are not supported. Over MCP it is the `fastsim_install` tool. The [FastSim guide](/guides/fastsim/) covers the whole flow.

| Flag | Default | Meaning |
|---|---|---|
| `--platform <ios\|android>` | `ios` | The platform to install. |
| `--version <version>` | `latest` | The release to install. |
| `--variant <name>` | this machine's build | A build by name, such as `linux-x64-android`. |
| `--line <line>` | | Also install, into that release, the extra host line that the app's `react-native-worklets` version needs. |
| `--cloud <url>` | the service you signed in to, else `https://lynkeus.io` | The service to ask. |
| `--force` | | Install again even when that release is already installed. |
| `--no-browser` | | When a sign-in is needed, print its address instead of opening it. |

`LYNKEUS_FASTSIM_DIR` moves the install folder. Exits with `2` when there is neither a key nor a sign-in, and with `1` when the service refuses or the download fails.

### `lynkeus fastsim grant`

```bash
lynkeus fastsim grant [--platform ios|android] [--variant <name>] [--print] [--cloud <url>] [--nonce <hex>]
```

Checks that this machine may start Lynkeus FastSim: it asks lynkeus.io with the same key or sign-in as [`lynkeus fastsim install`](#lynkeus-fastsim-install). [`lynkeus case run`](#lynkeus-case-run) does this by itself before it starts FastSim hosts, so you only need this command to check access. The grant is bound to this machine's install id. With `--nonce <hex>` (32 hex characters) it is also bound to one host start, which is how `fastsim-run` asks for one before every host; such a grant is never cached or reused. At a terminal it prints a summary without the token; `--print` and `--json` include it, and so does a pipe. Exits with `2` when there is neither a key nor a sign-in, and with `1` when the service refuses or cannot be reached. It is not an MCP tool. Hosts check in with lynkeus.io while they run and stop with exit code 5 if the license is revoked or expired, the key or seat is gone, or the host binary is not one Lynkeus released.

| Flag | Default | Meaning |
|---|---|---|
| `--platform <ios\|android>` | `ios` | The platform to check. |
| `--variant <name>` | this machine's build | A build by name. |
| `--print` | | Print the token even at a terminal. |
| `--cloud <url>` | the service you signed in to, else `https://lynkeus.io` | The service to ask. |
| `--nonce <hex>` | | Bind the grant to one host start (32 hex characters); not cached. |

### `lynkeus fastsim start`

```bash
lynkeus fastsim start [bundle] [--platform <ios|android>] [--kit <dir>] [--timeout <ms>]
```

Starts a Lynkeus FastSim host on a bundle made with `fastsim-bundle` and attaches the session to it, so you can explore the app on FastSim before writing a case: [`screen`](#lynkeus-screen), [`press`](#lynkeus-press), `type`, `screenshot` and the other commands drive it from then on, and each answer starts with `[FastSim iOS]` or `[FastSim Android]`. An app that was already attached stays attached, but nothing drives it until FastSim stops. It is meant for an MCP client (`fastsim_start`) or a [`lynkeus session`](#lynkeus-session). With no bundle folder it takes the last bundle under `.lynkeus` for the platform. It uses the newest installed FastSim for the bundle's platform and waits up to `--timeout` for the app to attach. A folder that holds no bundle yet (or no bundle under `.lynkeus` at all, then `.lynkeus/fastsim-<platform>`) is made first, and a bundle older than the app's code, or made without the `build.env` values in `lynkeus.config.json`, is bundled again first, as [`lynkeus case run`](#lynkeus-case-run) does; when that fails, no host starts and the answer gives the command to run. The answer gives the host's log (`<bundle>/hosts/<port>.err`).

| Flag | Default | Meaning |
|---|---|---|
| `--platform <ios\|android>` | the one the folder's name says, else the platform installed | The bundle to take or make. |
| `--kit <dir>` | the newest one installed for the bundle's platform | The FastSim folder to use. |
| `--timeout <ms>` | `60000` | How long to wait for the app to attach. |
| `--window` | | Show the app in a window, for a person to look at and use. Lynkeus FastSim has a window on a Mac only. |
| `--no-backend` | | Do not start the backend that `backend` declares when it does not answer. |

### `lynkeus steps`

```bash
lynkeus steps <steps> [--fresh] [--pace <ms>]
```

Runs steps on the attached app the way a case would, without a case. `steps` is a YAML list, and each item is anything a case can hold: a fixtures command, a macro from `cases.macros`, or an app step. They run in order and the app stays where they leave it. No teardown runs, no mock is cleared, nothing is written and no report is made.

This is for an app someone asked to see in a state, such as signed in as a user with a balance. Over MCP, after `fastsim_start` with `window`, the steps run on that FastSim app:

```yaml
- create_user: { as: u }
- app.login: { as: u }
```

| Flag | Default | Meaning |
|---|---|---|
| `--fresh` | | Forget the names earlier calls gave with `as`. Without it, a name lasts for the session. |
| `--pace <ms>` | none | Wait this long after each step of the app. |

It stops at the first step that fails, prints the screen and exits with 1. For something to keep and run again, write a case.

### `lynkeus fastsim stop`

```bash
lynkeus fastsim stop
```

Stops the host [`lynkeus fastsim start`](#lynkeus-fastsim-start) started. The host also stops when the session or the MCP server ends.

## headless

Commands for the headless host: the app hosted in Node under jest, with no simulator. See [Headless](/platforms/headless/).

### `lynkeus headless start`

```bash
lynkeus headless start [--entry <file>] [-- <jest arguments>]
```

Hosts the app in Node (jest and React Native Testing Library) and waits for a driver. It speaks the same protocol as a device. Alias: `headless`.

It needs the project's token and refuses to start without it: the one `lynkeus init` or `lynkeus headless init` wrote to `.lynkeus/token`, or `LYNKEUS_TOKEN` in the environment, which wins. The app's API base comes from the environment variable the app reads it from (Lynkeus detects the name; `apiEnv` in `lynkeus.config.json` overrides it), or else from `apiUrl` in `lynkeus.config.json`. An app that reads no address gets none. The variables in `build.env` are set too, over the environment, as for the device build and FastSim bundles. The host's own test file lives in `.lynkeus/host/`, so it never runs in the app's own jest. It takes back the unit-test mocks of the app's jest setup, unless that setup reads `LYNKEUS_HEADLESS`. Each run lists the native modules nobody provides, which are answered empty. `LYNKEUS_PORT` moves the host and its driver together. `LYNKEUS_HOST` says where the driver is listening, for a host that does not run in the same place as its driver. Arguments after `--` go to jest. When the host crashes, the last lines printed say what the error usually means.

| Flag | Default | Meaning |
|---|---|---|
| `--entry <file>` | `entry` in `lynkeus.config.json`, else an entry an earlier version wrote (`qa/headless.tsx`, `<cases.dir>/headless.tsx`), else `lynkeus.headless.tsx` | The headless entry file. |

```bash
lynkeus headless start
API_URL=http://127.0.0.1:3000/ lynkeus headless start
```

### `lynkeus headless init`

```bash
lynkeus headless init [--entry <file>] [--component <App.tsx>] [--api-env <NAME>] [--auto] [--force] [--no-install]
```

Writes the headless entry: the default mocks and your app's own entry (`registerRootComponent` or `AppRegistry`), so the root component runs as on a device. React Navigation is found by itself. The network fence, not the entry, keeps the app off hosts that are not local. It also adds jest, Testing Library, `lynkeus-headless` and the jest preset the app needs (`jest-expo` for Expo) as development dependencies, and makes the project's token in `.lynkeus/token` when there is none. A Lynkeus pre-release that Yarn's minimum release age holds back is preapproved in `.yarnrc.yml` and installed again, as [`init`](#lynkeus-init) does.

It stops with `no App component found` when it finds no root component and `--component` names none. An Expo Router app gets an entry of its own that renders its routes.

| Flag | Default | Meaning |
|---|---|---|
| `--entry <file>` | `entry` in `lynkeus.config.json`, else an entry an earlier version wrote (`qa/headless.tsx`, `<cases.dir>/headless.tsx`), else `lynkeus.headless.tsx` | The headless entry file. |
| `--component <App.tsx>` | | The file of the `App` component. It is found through the app's own entry when it can be. |
| `--api-env <NAME>` | `apiEnv` in `lynkeus.config.json`, else the variable the app's source reads | The environment variable the app reads its API base from. With none found, none is assumed. |
| `--auto` | | Also mount the agent from `index.js` with `auto()`, as [`lynkeus init`](#lynkeus-init) does. |
| `--force` | | Overwrite an existing entry. |
| `--no-install` | | Do not add jest, Testing Library and `lynkeus-headless` to the project. |

### `lynkeus headless doctor`

```bash
lynkeus headless doctor [--entry <file>] [--fix] [--explain <text>]
```

Lists what Lynkeus mocks, which native modules of the app nobody provides (they are answered empty) and how to give each a real answer, and whether the installed React Native Testing Library is one `lynkeus-headless` supports (12, 13 or 14).

| Flag | Default | Meaning |
|---|---|---|
| `--entry <file>` | `entry` in `lynkeus.config.json`, else an entry an earlier version wrote (`qa/headless.tsx`, `<cases.dir>/headless.tsx`), else `lynkeus.headless.tsx` | The headless entry file. |
| `--fix` | | Write stubs for the uncovered modules into the entry, and add Lynkeus to the `transformIgnorePatterns` allow-list of your Jest configuration. |
| `--explain <text>` | | Turn a jest error into its usual cause and fix. Paste the first line of the error, not the stack. |

```bash
lynkeus headless doctor --explain "Cannot find module '~hooks' from 'src/App.tsx'"
```

## Modes

Three invocations are not commands in a group. They change how the other commands are reached.

### `lynkeus session`

```bash
lynkeus session
```

Keeps one connection open and reads commands on stdin, one per line, each a JSON array of arguments. It answers one JSON object per line. A command on its own pays for a process and a connection; a step in a session costs about 50 ms.

```bash
printf '%s\n' '["press","#next-button"]' '["wait","Settings.Main"]' '["screen"]' | lynkeus session
```

| Line | Meaning |
|---|---|
| `{"ok": true, "out": "…", "json": …}` | The command succeeded. `out` is what the terminal would print. `json` is present when the command has machine-readable output. |
| `{"ok": false, "error": "…", "why": "…"}` | The command failed. `why` is present when Lynkeus could read a reason from the app. |

The first line it prints is `{"ok": true, "out": "attached (<name>)"}`, once the app has attached. The line `["exit"]` ends the session. A session is for commands that act on the attached app, so a command that needs no app is not available in it: `init`, `status`, `map build`, `map ci`, `map changes`, `events`, `funnel`, `headless start`, `headless init`, `headless doctor`, and the `report` and `fixtures` commands. Others are left out on purpose: `case run`, `case status`, `case prepare`, `case init`, `case coverage`, `case impact`, `case new`, `ci`, `flake`, `smoke`, `crawl` and `record`. `case here` works in a session. `lynkeus help <command>` says whether a command is.

### `lynkeus mcp`

```bash
lynkeus mcp [--full]
```

Serves commands as MCP tools over stdio, for an AI agent. Without flags it serves the core: `status`, `init`, `setup`, `guide`, `screen`, `press`, `type`, `swipe`, `back`, `wait`, `why`, `call`, `mock`, `os deeplink`, `os notification`, `os appstate`, `os language`, `map show`, `map plan`, `smoke`, `crawl`, `record`, `case run`, `case status`, `case stop`, `evidence`, `case init`, `case new`, `case here`, `case coverage`, `case impact`, `fixtures describe`, `fixtures check`, `headless init`, `headless doctor`, `fastsim install`, `fastsim start`, `fastsim stop`, `reports`, `report html`, `cloud` and `ci setup`. See [AI agents](/guides/ai-agents/).

| Flag | Meaning |
|---|---|
| `--full` | Serve every command that needs the app or the graph, at more tokens per turn (see [AI agents](/guides/ai-agents/)). |

When `language` or `locale` is set in `lynkeus.config.json`, the server also offers an `app_locale` tool that reports them.

A tool takes its command's flags by name (`timeout`, `what`). Where a case step spells an argument otherwise, the tool takes that spelling too: `timeoutMs` for `timeout`, and on a tool whose first argument is a target (`wait`, `press`), `target` or `testId` for it. So `wait { target: "#pay", timeoutMs: 8000 }` works as written in a case.

### `lynkeus help` and `lynkeus commands`

```bash
lynkeus help [command] [--markdown]
lynkeus commands
```

`lynkeus help` prints the usage. `lynkeus help <command>` prints one command, including what it needs (the app, the graph, or nothing) and whether it is available in a session or over MCP. `lynkeus help --markdown` prints the full reference as Markdown. `lynkeus commands` prints the name of every command, one per line.

## Global flags

Every command accepts these.

| Flag | Default | Meaning |
|---|---|---|
| `--root <dir>` | the current folder | The app's folder: where `lynkeus.config.json` and `.lynkeus/` live. |
| `--device <udid\|name>` | | The simulator to use, by udid or by name, or an Android emulator by its `adb` serial. |
| `--app <bundleId>` | | The app's bundle id, for launching and for simulator commands. |
| `--launch` | | Relaunch the app before attaching. Needs `--app`. |
| `--attach-timeout <ms>` | `15000` | How long to wait for the app to attach. |
| `--json` | | Print machine-readable output, when the command has one. |
| `--help` | | Print the command's help. |

`--device`, `--app` and `--attach-timeout` can also come from the environment or from `lynkeus.config.json`. Flags win over the environment, and the environment wins over the file. See [Configuration](/reference/configuration/) and [Environment variables](/reference/environment-variables/).
