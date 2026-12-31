---
title: Case format
description: The case file in full — frontmatter, setup and steps, every verb with its parameters, conditions, references, macros and interruptions.
---

A **case** is one test, written as a Markdown file that a person can read from top to bottom: what has to exist, what the user does, and what must be true afterwards. This page is the complete reference of that file. For a guided introduction, read [Writing cases](/guides/writing-cases/) first.

`lynkeus case run` runs cases. Its flags are in the [CLI reference](/reference/cli/#lynkeus-case-run); the project settings a case relies on are under [`cases` in the configuration](/reference/configuration/#cases).

## A complete case

```md title="cases/points.md"
---
id: points
title: "A user who was given points sees them on the first screen"
description: >
  The balance on the home screen follows the backend without a restart.
---
setup:
  - create_user: { as: u, name: "Ana" }

steps:
  - app.see: { text: "Hello" }
  - give_points: { user: u, points: 25 }
  - app.see: { text: "25 points", timeoutMs: 10000 }
  - assert: { user: u, path: points, equals: 25 }

expected: |
  The points on screen and the points the backend holds are both 25.
```

The file has two parts, both YAML:

- The **frontmatter**, between the two `---` lines, names the case.
- The **body** has three keys: `setup` (what to prepare), `steps` (what to do and check) and `expected` (what that proves, in words).

Each entry of `setup` and `steps` is one **step**: a single key, the verb, and its value. Here `create_user` and `give_points` are fixtures of the project, `app.see` drives the app, and `assert` reads the backend.

## Frontmatter

The file must start with `---` on its first line. A file without frontmatter is refused with `no frontmatter (a case starts with --- and its id)`.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `id` | string | the file name without `.md` | The case's name in output, reports and file names. Two case files with the same id are refused before anything runs, with both files named, because a result, its retry, its flake history and its frames could not be told apart. |
| `title` | string | none | One line saying what the case proves. Printed when the case starts and shown in reports. |
| `description` | string | none | What the case proves, in a paragraph. Shown above the steps in a report. |
| `why` | string | none | What breaks for people if it fails. Shown in a report. Since 0.5.0. |
| `given` | string | none | What is true when it starts: who the user is, what is installed. Shown in a report. Since 0.5.0. |
| `ticket` | string | none | The ticket the case covers. Shown in a report. Since 0.5.0. |
| `knownBug` | object | none | `{ reason, fails }`: why the case fails today, for a bug in the app that is not fixed yet, and where. See [A known bug](#a-known-bug). |
| `matrix` | object of lists | none | Inputs to run the case over. See [Matrix](#matrix). |
| `exclusive` | boolean | `false` | `true` runs the case with no other case at the same time under `case run --jobs`: it waits for the cases in flight to end, and no other starts until it has ended. For a case that changes state every case shares, such as a global feature flag. Its setup is never made ahead. |
| `launch` | object | the run's | The case's own clock, for a case that depends on the time of day. `{ time: "12:00" }` starts the app's clock at that time on the date the case starts, in UTC unless the time ends in an offset (`"09:30-03:00"`); `{ epoch: "2026-03-01T09:00:00Z" }` starts it at that instant, date included. Every other case keeps the run's clock (`launch.epoch`, `--epoch`). See [A case's own clock](#a-cases-own-clock). |
| `targets` | list of strings | `cases.targets` | Where this case must pass, replacing the project's list for this case: `[ios, android]` for a case that needs a feature only a device has. Same names as `cases.targets`. `case run --on targets` and `lynkeus ci` read it, and so does a run on one host (`--host`, or a `--host-command` that starts headless or FastSim hosts, with or without `--jobs`): a case that leaves that host out is skipped and said. |

Other keys are allowed and ignored by the runner, except the ones that belong to `cases` in `lynkeus.config.json` (`nativeMocks`, `nativeViews`, `nativeHttp`, `macros`, `interruptions`): those are refused, because in a case they would do nothing.

### A known bug

A case that checks the right behavior fails for as long as the app has the bug. Mark it with the reason and with where it fails, and it stops turning every run red without being skipped:

```yaml
---
id: transfer-total
knownBug:
  reason: "the total leaves out the fee, #123"
  fails: "Total $12"
---
```

`fails` is the step it fails at as the run prints it, or part of it, or part of its error.

- While it fails there, the run lists it apart as a known bug (`🐞`), with its evidence, and it does not change the exit code. It is not tried a second time.
- Once it passes, the run fails and says to remove `knownBug`, so the case goes back to guarding the behavior.
- A failure anywhere else is an ordinary failure, and says it is not the known bug: another step broke, and the mark must not hide it. So is one in `setup`, a host that exits, a fixtures command that does not answer, no app attached.

With a reason alone (`knownBug: "the total leaves out the fee"`) the case counts as failed, and the run gives the line to write. A mark without a reason is refused before the run starts, and by `--dry-run`. In `cases.jsonl` the case keeps its real `result` and carries `knownBug`; `totals.knownBugs` in `run.json` counts them, and `totals.failed` does not.

### A case's own clock

A run's `epoch` holds for all its cases, and the backend keeps its own time. A case whose screen depends on the time of day, such as a payout option the app offers only outside a provider's nightly maintenance window, sets its own clock instead:

```yaml
---
id: withdraw-to-bank
launch: { time: "12:00" }
---
```

- `time` is `"HH:MM"` or `"HH:MM:SS"`, in UTC unless it ends in an offset (`"12:00Z"`, `"09:30-03:00"`). The date is the one the case starts on, in that offset, so the app's clock stays within a day of the backend's. Quote it: some YAML readers take an unquoted `12:00` as a number of minutes, and the run says so.
- `epoch` is an instant, as `--epoch` takes it. It moves the date too, which a backend that checks dates (a token's expiry, a quote's validity) may refuse.
- Only the clock belongs to the case. The seed, locale and time zone hold for the whole run; a `launch` with any other key is refused before the run starts, as is a time or instant that cannot be read.

Where it applies:

| Target | The case's clock |
|---|---|
| Lynkeus FastSim | The case's host starts with it, and so does each `app.relaunch`. |
| Headless, a host per case (`--host-command`, `--fresh-hosts`) | The same. |
| Headless, a host shared by cases (`--host`, `--keep-hosts`) | The host's launch clock moves before the reset that mounts the app for the case, and moves back for the next case without one. A headless host older than this option leaves the clock as it was, and the case says so. |
| A project's own `--host-command` | `LYNKEUS_EPOCH` and `{epoch}` carry it, as they carry `--epoch`; the command decides what to do with it. |
| Simulator, emulator or phone | Not applied: the device keeps its own clock, which Lynkeus does not move. The case runs on the device's time and passes or fails on it, with a warning under its line (`brief` too) that the clock was not applied. Where the time matters on a device, mock the answer that depends on it. |

A run's log says, for each case with its own clock, the instant its app started at.

## Body

| Key | Type | Meaning |
|---|---|---|
| `setup` | list of steps | What has to exist before the test. A step that fails here stops the case, even with `--continue`. |
| `teardown` | list of steps | What puts back what the case changed outside the app, such as a face enrolled on a shared Simulator. It runs after the steps, whether they passed, failed or were skipped. A step that fails there does not change the result and is not counted among the case's steps; the result names it as a warning (`warnings` in `cases.jsonl`, a ⚠ line in the answer), under the case's line on each target of `--on` too, with `brief` or without. A run cut by a timeout never reaches it. |
| `steps` | list of steps | The test itself. |
| `expected` | string | What a passing run proves, for the reader. The runner does not evaluate it. |

All three are optional. `setup` and `steps` use the same step syntax and the same verbs. The difference is what a failure means, and that a setup made only of fixtures can be run ahead of time by `lynkeus case prepare`.

When the run starts a host for each case (FastSim, or the headless host without `--keep-hosts`), the app starts only after the setup's first steps that need no app: fixtures, `exec` and `assert`, up to the first `app.` step, macro or `on:` block. An app that reads the backend as it starts (feature flags, a session) therefore sees what the setup changed, with no `app.relaunch`. The rest of the setup runs once the app is up. A Simulator, emulator or phone already runs the app before the case, so a case that needs the app to read its setup there still starts with `app.relaunch`.

## How a step is read

A step is written `verb: value`, or as a bare word when the verb takes no value:

```yaml
steps:
  - app.back
  - app.press: "#next-button"
  - app.type: { text: "ana@example.com", target: "#email" }
```

An entry with more than one key is refused: ``must be one step, as `verb: value` ``.

The verb decides who performs the step:

| Verb | Performed by |
|---|---|
| A name in `cases.macros` | The steps the macro stands for. Macros are looked up first, so a macro can be named `app.login`. |
| `app.<something>` | The app, through the agent. |
| `assert` | The backend, read through the `inspect` fixture. |
| `exec` | A shell command. |
| Anything else | A fixture of the project. |

### What happens when a step fails

Before it bundles an app or starts a host, `case run` reads every case it was given as a dry run does, and refuses to run any of them when one has a step it cannot run: a verb Lynkeus does not have, a key a step does not read, an `on:` condition it does not know, or an alias (`{{v.name}}`, or `user: v` with [`cases.refs`](#fixtures)) that no step of the case creates with `as:`. It answers in under a second, with every problem of every case on its own line, instead of one failed run per problem minutes in:

```text
✗ nothing run: 2 problem(s) found before starting any host; fix them and run again
  cases/pay.md (pay) step 4 app.wait target: #done, shiny: true: wait has no shiny
  cases/pay.md (pay) app.see text: {{v.name}} reads alias 'v', which no step creates: add `as: v` to the step that creates it
```

A failed step stops the case. The remaining steps are reported as skipped, unless `case run --continue` was given. The report keeps the screen as it was, the requests the app had made, and why the step failed. A request that one of the case's own mocks answered is marked `(mocked)` in that evidence, and the reasons never blame the backend for it. See [Mocked answers](#mocked-answers).

A step has one of four results:

| Result | Meaning |
|---|---|
| `passed` | It did what it says. |
| `failed` | It did not. The case fails. |
| `skipped` | It was not run: an `on:` condition did not hold, an `optional` press found nothing, or an earlier step failed. |
| `unsupported` | The host has no way to do it: it lacks a command of Lynkeus's own, as a simulator does for `app.network` or `app.clock`, which only the headless host has. The case stops there with result `unsupported`. It is not retried and does not fail the run. A command your app was meant to register is not this: it fails. |

## Targets

Steps that touch or look for an element take a **target**, written as a string:

| Spelling | Matches |
|---|---|
| `"#next-button"` | The element with that `testID`. |
| `"Continue"` | A control (button or input) by exact label, then by substring. A paragraph only by its exact text. |
| `"12"`, or `12` unquoted | The element at that index in the screen listing. |
| `"364,84"` | A point, in window points. |
| `"#row[2]"` | The third match (counted from 0). |
| `'"Next"'` | The text between the inner quotes, and only ever a text. |

In YAML, quote a target that starts with `#`: an unquoted `#` starts a comment.

### Quoted targets

The quotes in the table above are YAML's: they mark a string and do not reach Lynkeus. A target that carries quotes of its own, inside YAML's, is the text between them and never a route, an index or a `testID`.

```yaml
- app.wait: Next          # a route called Next
- app.wait: '"Next"'      # the element that says Next
- app.press: "12"         # the element at index 12
- app.press: '"12"'       # the control labeled 12
```

Either kind of quote works on the inside, as long as YAML's are the other kind: `'"Next"'` or `"'Next'"`.

:::note[Since 0.3.0]
Before 0.3.0 the inner quotes stayed in the text, so the target matched nothing, and `app.wait` could only read a capitalized word as a route.
:::

### `testId` in place of `target`

Where a step takes `target`, it also takes `testId`: the same name without the `#`. Give one or the other. `app.press`, `app.type`, `app.swipe`, `app.wait` and `app.see` accept it.

```yaml
- app.press: { testId: next-button }                       # target: "#next-button"
- app.type: { text: "Ana", testId: name-input }
- app.swipe: { direction: left, testId: carousel }
```

Before 0.3.0 only `app.see` accepted it, and the other steps refused it with errors such as `press has no testId`.

## Steps that drive the app

### `app.press`

Presses an element. It waits for the control to be listed, in the window, enabled and no longer moving before it presses.

```yaml
- app.press: "#next-button"
- app.press: { target: "#like-button", within: "hi from Ana" }
- app.press: { target: "#promo-close", optional: true }
- app.press: { target: "#message", hold: 600 }
- app.press: { testId: next-button }
- app.press: { text: "Continue" }
- app.press: { x: 370, y: 437 }
```

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `target` | target | required, unless `testId`, `text`, or `x` and `y` are given | What to press. A plain string value is the target. |
| `x`, `y` | number (points) | | In place of `target`: a point in the window, the same as `target: "370,437"`. `target: { x: 370, y: 437 }` works too. Fractions are rounded to whole points. |
| `testId` | string | | In place of `target`: the element with that `testID`. Since 0.3.0. |
| `text` | string | | In place of `target`: the element with that text. With `target` or `testId`: the element with that text inside that target, as `within` reads it, so `{ target: "#card-0", text: "Pay" }` presses the Pay button of the first card. Since 0.3.0. |
| `within` | target | | Among several matches, take the one nearest this `#testId` or text. |
| `nth` | number | | Take the nth match, counted from 0: matches that say the whole text come first, then those that only contain it. |
| `contains` | boolean | `false` | With a target that is a text: press the first element whose text contains it, as `app.see` matches with `contains`, such as `"60"` for a chip that reads `+$60`. The step waits for it up to `timeoutMs` (5 s if not given), then presses it by its whole text. `within` narrows the search. With `testId`: press the first element whose `testID` contains it, such as `{ testId: "-account-0", contains: true }` for `savings-account-0-item`. A text never matches a `testID`; when only a `testID` holds the words, the error says so and shows this form. |
| `scroll` | boolean | | Leave it out and a target that is not listed, or is outside the window, is scrolled to as `app.see` does. `scroll: true` also makes an `optional` press look down the page before it skips the step. `scroll: false` presses only what is already there, without scrolling. |
| `optional` | boolean | `false` | Press only if the target is on screen once the app has gone quiet. Otherwise the step is skipped, not failed. A target that is in the app's tree but moving, such as a button on an auto-advancing carousel, gets the same wait for it to hold still that a plain press gets (the step's `timeoutMs`, else 3 s). If it is skipped because it never held still, the run says so in a warning. A target that is not in the tree at all is decided absent within a second, even on a screen that keeps changing, and the run says it was skipped as absent. One that is absent costs up to 1.5 s on a screen that keeps changing; after an `app.wait` that settled which screen it is, `timeoutMs: 200` skips it sooner. |
| `hold` | number (ms) | `50` | Keep the finger down this long. About 600 is a long press. |
| `timeoutMs` | number (ms) | `3000` | How long to wait for a control that is still disabled or covered, whether the target is a `#testId`, a text or an index. When the step gives it, it also bounds the wait for the target to be listed and the scrolls toward it. |
| `js` | boolean | `false` | Call the element's `onPress` directly instead of synthesizing a touch. |
| `covered` | boolean | `false` | Press the target where it is even though something covers it. The touch reaches what covers it. |

When the target is not listed, the step waits half a second and then scrolls to find it. When it is listed but outside the window, the step scrolls toward it. A target taller than the window (a card scaled past the screen edges) never fits in it, so when its center is on screen the step presses it there without scrolling.

On FastSim and devices, a target on another page of a horizontal pager (a `ScrollView` or `FlatList` with `pagingEnabled`, a `ViewPager`, a carousel of slides) is reached the way a person reaches it. The page is searched first, since tabs often repeat the same control further down. Then the pager is dragged across its own frame, a page at a time towards the target, up to 10 pages, and the target is pressed once it is in the window. If the pager does not turn under a drag (it changes page only from a button), the step fails with `on another page of a pager` and the drag coordinates to use instead. The headless host presses such a target where it is, without turning the pager.

A target still covered once the wait for it to clear has run out fails the step instead of pressing: the touch would reach whatever is on top, and the step would pass with nothing pressed. The error names what covers it, such as `#logout is covered by #promo-sheet at 0,400 390×444`. Close that first (press it, or `app.back`), or give `covered: true` to press anyway. Before 0.7.7 such a press passed.

A control that is still disabled once that wait has run out fails the step too, since a touch on it does nothing: `"Continue" stayed disabled for 3.0 s: a touch on it does nothing, and nothing would be pressed`. Do first whatever enables it (fill the form, accept the terms), or give the step a longer `timeoutMs` when the app takes a while. An `optional` press on such a control is skipped, and the run says so in a warning. What only sits inside a control is pressed as before, because the touch reaches that control: a read-only field (`editable={false}`) or a label with `disabled` in something that opens a picker, or a disabled button inside one that is on. To check that a button is off, use `app.see` with `enabled: false` instead of a press. Before 0.7.7, a press by text or index did not wait for its control to be enabled, and a disabled one passed with nothing pressed.

A point (`app.press: "390,450"`) is pressed where it is: the step does not look for it, scroll or wait for anything to clear, whatever covers the point (a drawer's overlay, say). A step that spends more than 3 s finding its target, passed or not, is named in the case's warnings with the time, so a slow target shows up before it slows the whole suite.

A step that names nothing to press fails with `app.press needs a target`, in a run and in `--dry-run`. Before 0.7.7 the object form `{ x, y }` passed `--dry-run` and then failed this way when the case ran.

While the screen has requests in flight, the press waits up to 1.5 s for them to land first: their answer re-renders the screen, and a tap that comes meanwhile can reach a control that is being replaced and do nothing. A screen that is still loading after that (one that polls) is not waited for again in the same case. When a press still came while the screen loaded and nothing followed it (no new screen, no new request, no text changed), the case's warnings say so, and a failure in the next step names that press first. Any other press the app did not answer at all, with no render and no request in the second after it, is a warning too (`app.press #withdraw changed nothing: …`): the app may have ignored a touch that came mid-transition, or the control does nothing yet. The step still passes, since a press whose effect is native only (a haptic, a share sheet) renders nothing either, but a failure in the next step names that press first.

A press can still be lost on a screen that keeps re-rendering (a balance that ticks, a refetch when a screen comes back). When the `app.wait` for a route right after a press times out, and since that press the app went to no screen and sent no request other than a `GET`, Lynkeus presses the same target once more and waits again. If that reaches the route, the case passes with a warning naming the lost press; if not, the error says the press changed nothing. The same goes for the next step when it is a request wait the press never sent (`app.wait: { request }`), a wait for a target, or another press whose target never came (a sheet's button): those two also need the first press's own target still on screen, uncovered, as a press that opened something over it was not lost. Wait for such a screen to settle before pressing (`app.idle`, or `app.wait` for its last element).

### `app.type`

Types text. With a `target`, the step waits for the field to be there and taps it first.

```yaml
- app.type: { text: "1155550123", target: "#phone-input", submit: true }
- app.type: { text: "482913", testId: code-input, timeoutMs: 15000 }
```

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `text` | string | required | What to type. A plain string value is the text, typed into the focused input. |
| `target` | target | | The field to tap first. `testId` is accepted in its place. |
| `within` | target | | Among several matches, take the one nearest this target. |
| `nth` | number | | Take the nth match, counted from 0: matches that say the whole text come first, then those that only contain it. |
| `submit` | boolean | `false` | Press the return key afterwards. |
| `clear` | boolean | `false` | Clear the field first. |
| `paste` | boolean | `false` | Insert the whole text at once instead of key by key. |
| `timeoutMs` | number (ms) | `5000` | With a target: how long the field may take to arrive. A field that mounts a moment after its screen, such as a code input, takes what is typed only once it is there. Since 0.3.0; before, the step refused it with `type has no timeoutMs`. |

A target field that is in the tree but takes no touch yet (listed as `~inert`), such as a code input on a screen still sliding in, is waited for within `timeoutMs` until it takes a tap or holds the focus, as `app.press` waits for its target. On a Simulator, emulator, phone or FastSim the keys reach only the focused field, so a field that stays inert and never takes the focus fails the step once the wait runs out, with `#code-input stayed inert (a view over it takes no touches) for 5 s and never took the focus`. Before 0.7.7 the step typed at once and failed with `No focused text input`. A field kept under views of its own by design (a one-time-code input behind its digit boxes) that holds the focus is typed into without the wait, and the headless host types into such a field even without the focus.

The target must be a text field, or hold one. A PIN or amount keypad the app draws as buttons is not a field: typing on it fails, naming what was found, and nothing is typed. Press its keys instead (`app.press: "1"`, then `"2"`, …).

Without a `target`, the keys go to the field that has the focus. When no field has it (a failed attempt took it away, say) and nothing on screen changes, the step fails with `nothing was typed: no field had the focus`, instead of passing with the field unchanged. The same holds for a target field drawn under another view (listed as `~inert`), which the step does not tap: press the view drawn over it first, or name a field that takes a tap.

If the field ends up under the software keyboard, a step that looks for something below it fails with `the software keyboard is up … and is over it`. Close it with `app.call: { command: dismissKeyboard }`, or press something outside the field, before the next step looks there.

### `app.swipe`

Drags a finger, across the window or on an element.

```yaml
- app.swipe: up
- app.swipe: { direction: left, target: "#carousel" }
- app.swipe: { from: "40,400", to: "340,400" }
```

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `direction` | `up`, `down`, `left`, `right` | | The way the finger goes: `up` shows what is further down the page. A plain string value is the direction. |
| `target` | target | | Swipe on this element: drives its own gesture (a slider, a sheet). The whole drag is kept inside the window. `testId` is accepted in its place. |
| `distance` | number (points) | 60% of the window in that direction | How far to drag, with a `target`. |
| `from`, `to` | `"x,y"` or target | | Both ends of the drag, instead of a direction: a point, or a target, which stands for its center. |
| `durationMs` | number (ms) | `250` | How long the drag takes. |
| `optional` | boolean | `false` | Skip the swipe when its `target` is not on screen within 3 s, for a card or banner that shows only sometimes. It needs a `target`. |

`app.swipe` does not take `timeoutMs`. With a target, it waits by itself until the target is on screen and takes touches (up to 5 s), holds still (up to 3 s) and has nothing over it (up to 1 s), so a slider in a sheet that is still opening is dragged where it lands. If the target slid across the direction of the swipe while the finger moved and the app did nothing with it (no render, no request, no new screen), the swipe is made once more, with a warning.

On a device, a swipe is followed by a wait for the screen to stop moving. A pager keeps going after the finger lifts, and would swallow a swipe sent into that momentum.

On a device or Lynkeus FastSim, a swipe after which the screen reads exactly as before (no element moved, no text changed and, on FastSim, the app rendered nothing) passes with a warning, which the run's answer shows even when the case passes: the finger landed on something that does not take that gesture, such as a slider whose knob sits elsewhere or a pager already at its last page. [`app.dump: { points: true }`](#appdump) gives each element's center, for a drag with `from` and `to`. Headless scrolls nothing, so it is not checked there.

### `app.wait`

Waits for something. The value decides for what.

```yaml
- app.wait: Settings.Main                              # a route
- app.wait: "#pay-button"                              # a target
- app.wait: 800                                        # milliseconds
- app.wait: { target: "#row-25", scroll: true }        # scroll until it is in the window
- app.wait: { target: "#spinner", gone: true }         # until it leaves
- app.wait: { target: "#submit", enabled: true }       # until it is there and enabled
- app.wait: { anyOf: ["#welcome", { text: "Try again" }] }  # whichever shows up first
- app.wait: { request: "POST /api/checkout", status: 201 }
```

| Value | Waits for |
|---|---|
| A route name | The app to be on that route. A word that starts with a capital letter, with more such words after dots, is read as a route. |
| A target | The element to be on screen. A control (a button, a field, a switch) must also take touches, as `app.press` needs: one under a view that takes no touches, such as a pager page still sliding in, is waited out. `scroll` does not change that: a control the app keeps inert until something else happens (a button that takes touches only once a vertical pager reaches its last page) needs that done first, such as an `app.swipe` on the pager per page, and the timeout says so. |
| A number | That many milliseconds. |
| An object | See the parameters below. |

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `target` | route or target | | What to wait for, written as a string (`"#buy"`, `"Perpetuals"`). An object here is read as the keys it holds: `target: { text: "Perpetuals" }` is `text: "Perpetuals"`, and `target: { testId: buy }` is `testId: buy`. An object with any other key is refused with the string to write. |
| `contains` | boolean | `false` | Wait for part of a text or a testID, as [`app.see`](#appsee) matches with `contains`: `{ text: "CONFIRM", contains: true }` holds for a button that says "CONFIRM IT". It waits up to `timeoutMs` and scrolls only with `scroll: true`; `gone: true` waits until no such element is left. |
| `within` | target | | A `#testId`: the match must be that element or inside it. A text: among several matches, take the one nearest it (a row's control, by what the row says). |
| `nth` | number | | Take the nth match, counted from 0: matches that say the whole text come first, then those that only contain it. |
| `gone` | boolean | `false` | Wait until it leaves the screen. For a route, until it is no longer the screen in front (nor a navigator that screen sits in): a screen left below another in a stack has gone. |
| `enabled` | boolean | `false` | Wait until the target is there, enabled and taking touches, such as a form button that waits on its fields. |
| `anyOf` | list of targets | | Accept the first of these that is present. `target` is not needed then. Each item is a string (`"#welcome"`, `'"Try again"'`) or a target as a single `app.wait` or `app.see` takes it: `{ testId }`, `{ text }`, `{ testId, text }` (that testID, saying that text: a list's row by what it says), with `nth` counted from 0, `contains: true` for part of a text or testID, `within`, and `enabled` or `value` to check its state. The step's own `enabled` holds for every item that does not say its own. A list of plain `{ testId }` and `{ text }` items is the agent's own wait; one with any other item is checked item by item, in order, as `app.see` checks one target and without scrolling, until one holds or `timeoutMs` runs out, and the timeout says what each item lacked. `scroll` cannot be combined with such a list. A capitalized word the app has as a route is that route (`anyOf: [SignIn, Welcome]`); one it does not have is a text. A dotted name such as `Welcome.Main` is always a route, and the screen on show counts as a known route even before a crawl writes the route map. A text matches part of a label, as in `app.press`: when the one that held matched only part (`"Google"` on a "Link Google" button), the case passes with a warning that names the label. Write the whole label or a testID to be sure. `gone` cannot be combined with it. |
| `scroll` | boolean | `false` | Swipe until the target is in the window and nothing covers it (a tab bar, a header). A covered target is moved out from under in a short swipe, so it does not leave the window on the other side. The swipe goes straight up or down the page and starts off any carousel. A target on another page of a horizontal pager (tabs swiped sideways, a carousel of slides) is looked for down this page first, since the same control may be further down it; then the pager is dragged a page at a time towards the target, up to 10 pages. When that does not bring it, the step fails with a note to open that page first. |
| `request` | string | | Wait for a request the app made, written `METHOD /path`. A bare path matches any method. The path matches when the request's path ends with it. A `?` part names parameters the request's query must hold, in any order and among others: `GET /api/rates?to=USD` meets `/api/rates?from=ARS&to=USD`, `to=*` takes any value, and a `*` inside one stands for any text (`window=7d*`). A `**` in the query asks for nothing more than the parameters named. |
| `status` | number, class or `any` | any 2xx | With `request`: the status the answer must have. `4xx` (or `"4**"`) takes any answer of that class, and `any` whatever it answers. |
| `timeoutMs` | number (ms) | `10000` | Give up after this long, on the wall clock. On Lynkeus FastSim the app's own clock runs ahead while it animates or sleeps; a wait no longer runs out after a few hundred real milliseconds there. A request wait that runs out still takes a match that was sent in time and is waiting for its answer, and gives an app still busy with the step before up to 3 s to go quiet and send it, which a loaded machine needs. |

On a simulator or emulator, a wait for a route also lets the new screen finish arriving: a native transition draws nothing React renders, so the step ends once the app has gone 0.5 s without rendering. A screen that keeps rendering in place, such as a balance that counts up, ends it once every element has stayed where it was for that long and nothing is loading. Either way the wait stops after 8 s.

A trailing slash does not matter when a request is matched: `GET /api/items` meets a call to `/api/items/`.

A path that changes with each run (an id in the middle) takes wildcards: `*` stands for one segment or part of one, `**` for any number of segments. `GET /api/v3/orders/*/status` meets `/api/v3/orders/8812/status`, and `GET /api/v3/**/receipt` meets any receipt under `/api/v3/`. A path that starts with `^` is a regular expression on the whole path, as in [`app.mock`](#mocked-answers). A whole line written as one regular expression, `^GET .+/cards(\?.*)?$`, is read as its method and a regular expression on the path. Several methods are written as an alternation: `^(PUT|POST|PATCH) .+/cards/.+/pin` matches any of the three. The same holds for `app.see: { request }`.

A `request` counts only the requests the app started after the previous acting step began, so an earlier screen's request to the same path does not pass for the one you mean. A screen that loads its data as it opens has often been answered before the wait for it begins: wait for what the data puts on screen, or put [`app.requests`](#apprequests) before the step that opens the screen to mark further back. When such a wait runs out, the error says so:

```text
no 2xx GET /api/cards within 10000 ms; GET /api/cards answered 200 before the action before this step began, and a request step counts only requests started after that
```

When no request the app made matches the pattern at all, the error names the closest ones it did make, so a typo or a different path shows at once (`no request the app made matches it, the closest: GET /api/v3/card/42`). A lone `*` stays inside one path segment, so `POST /api/loans*` does not match `POST /api/loans/12/accept`. When a request under the path would match with `**`, the error says that first, with the pattern to write: `` `*` stays in one path segment: POST /api/loans** matches POST /api/loans/12/accept``.

:::caution
A one-word label that starts with a capital letter, such as `Continue`, is read as a route by `app.wait`. Wait for such a control by its `testID`, with the `text` key (`app.wait: { text: Continue }`, which is always a text), or put the text in quotes of its own: `app.wait: '"Continue"'`. See [Quoted targets](#quoted-targets). When such a wait fails and the app has no route of that name that Lynkeus knows of, but the word (or one close to it) is on screen, the error says so and suggests the quotes; `lynkeus why Continue` says the same.
:::

### `app.see`

Asserts what the app shows or did. Everything the step names must hold at once.

```yaml
- app.see: "#pay-button"
- app.see: { text: "25 points", timeoutMs: 10000 }
- app.see: { route: Checkout.Confirm, testId: total, text: "€ 12.00" }
- app.see: { target: "#error-banner", absent: true }
- app.see: { request: "GET /api/orders", status: 200 }
- app.see: { event: signup_completed, props: { method: email } }
- app.see: { layer: true }
- app.see: { target: "Renders a boolean input.", contains: true }
```

A plain string value is a target, never a route. To assert a route, use `route`.

Letter case never matters, and spaces around a text do not count. A target that is a text matches an element's whole text; a control's label also matches a part of it. `contains: true` finds the text inside a longer one, such as a sentence in a paragraph. `text` on its own already looks inside every text.

A number is a text whenever the step says so: `text: "33"` and a target with `contains: true` look for the words "33", in `app.press`, `app.see` and `app.wait` alike. Only a bare number as the whole step, such as `app.press: 2`, names an element by its index.

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `target` | target | | The element must be on screen. `testId: total` is accepted in place of `target: "#total"`. |
| `within` | target | | A `#testId`: the match must be that element or inside it. A text: among several matches, take the one nearest it (a row's control, by what the row says). |
| `nth` | number | | Take the nth match, counted from 0: matches that say the whole text come first, then those that only contain it. |
| `text` | string | | With a target: the element, or an element inside it, must contain this text. Alone: some element on screen must contain it. |
| `contains` | boolean | `false` | With a target that is a text: an element whose text contains it matches, inside `within` when given; `nth` counts among those. With `testId`: the element whose `testID` contains it. A text never matches a `testID`. |
| `route` | string | | The app must be on this route. |
| `layer` | boolean or string | | `true`: a layer (a sheet, a dialog) is open over the screen. `false`: none is. A string: one is open and its `testID` contains the string. |
| `value` | string | | What a text field holds. With a target: that field, or the field inside it. Alone: some field on screen. The whole value matches unless `contains: true`. It reads text fields only, never another component's props (a QR code's `value`). On the headless host a field reads what its `value` prop says, so an uncontrolled field may not show what was typed into it. |
| `request` | string | | The app must have made this request, written `METHOD /path`, and it must have been answered: a request with status 0 (no network on the host, refused, aborted) fails the step and says so. |
| `status` | number | any answer | With `request`: the status the answer must have. `status: 0` checks for a request that got no answer. |
| `answered` | boolean | `true` | With `request`: `false` accepts a request that was only sent, answered or not. |
| `event` | string | | The app must have reported this analytics event. |
| `props` | object | | With `event`: properties the event must carry. Values are compared as text. Without `event` the step fails: `props` checks an analytics event, never a control. |
| `enabled` | boolean | | With `target` or `testId`: `false` checks that the control is there and disabled, `true` that it is enabled. |
| `above`, `below` | `"#testId"` or text | | The element stands over, or under, this other one on screen: `{ text: "Coffee today", above: "Rent last week" }` checks that a list puts the newest first. Both have to be in view. |
| `scroll` | boolean | `true` | On a device or FastSim: `false` never scrolls for it, and the middle of the element must already be in the window. |
| `browser` | string | | Lynkeus FastSim only: the app opened an in-app browser (SFSafariViewController, an auth session, expo-web-browser) at a URL that contains this text, such as `auth.example.com/login`, since the case began. FastSim draws no browser, so this step checks the URL the app asked to open. Elsewhere the step is unsupported: on a device the browser is on screen and in the frames. Whether or not a case checks it, a browser that opened is listed after the case, and a failed case's diagnosis names it. A sign-in through such a browser gets its callback from `nativeMocks` (`ASWebAuthenticationSession.callbackURL`, see [the configuration](/reference/configuration/#the-in-app-browsers-sign-in-callback)). |
| `absent` | boolean | `false` | Turn the assertion around: the step passes when the conditions do not hold. With `text`, any text that contains the words keeps the step failing, so `{ text: "Card", absent: true }` fails while "Card settings" is on screen; the failure names that text. To check that one element went away, name it by `testId`. |
| `timeoutMs` | number (ms) | `3000` | How long the conditions have to become true. A step that gives it is held to it, `absent` included: `timeoutMs: 150` gives up after 150 ms. Without it, a step that runs out while the app reports that it is busy keeps waiting, up to 12 seconds in total. `timeout`, the command flag's spelling, means the same. |

On a device, and on a host that lists only what its window shows, `app.see` looks further before its deadline counts: a short wait in case the target is arriving, a scroll in case it is below the fold, and a longer wait in case a carousel is about to show it. With a bottom sheet or a modal open, the short wait is up to 3 seconds, since a sheet's content often loads after it opens; the swipe starts on the sheet, never on the backdrop around it, and there is no scroll when the sheet leaves no room for one. Inside one it never scrolls back up further than it scrolled down, because a sheet's own scroller pulled down past its top closes the sheet. When a search still closes the sheet or leaves the screen, the step stops there, and its failure shows the screen as it was before the search. So a check can pass on a screen whose frame, before the step, did not show the target; when what you are checking is that an action brought something into view (a tab switched, an item chosen), say `scroll: false`. Headless only lays the screen out approximately and scrolls nothing, so a `scroll: false` check for something its layout puts outside the window is unsupported there.

There, what a person cannot see does not count: an element under a view the app does not list (a header, a native view), or one under a tab bar (two or more equal buttons side by side across the bottom of the window). It scrolls to bring such an element out, and fails if it cannot. An element under a control the app lists, such as a transparent pressable laid over a card, is still in view, so the step passes. The case's warnings then name what covers it (`"Pay" is seen but covered by #card-overlay at 0,250 400×200: a press on it reaches that instead`), because a press would land on that control. `absent` still asks only whether the app lists it.

A key the step does not read is an error, in a run and in a dry run: `app.see: { testId: continue-button, disabled: true }` fails with `app.see has no disabled`, where it used to pass whatever the button's state. So does `props` (or `sdk`) without `event`: `app.see: { testId: continue-button, props: { disabled: true } }` checked nothing before. A control's state is checked with `enabled`: `app.see: { testId: continue-button, enabled: false }`. `app.wait: { target: "#continue-button", enabled: true }` waits until a control is present, enabled and taking touches. `app.event` refuses keys outside its own (`name`, `props`, `sdk`, `absent`, `timeoutMs`) the same way.

A scroll search swipes in a column of the window where neither end lands on a control or a list that scrolls sideways, so a drag is not taken as a tap on a tile. If a search still leaves the screen (another route, or the sheet it searched closed), the step fails there, naming where the app went, with `scroll: false` first so that a short summary keeps it: ``scrolling to look for it left Services.Apps (`scroll: false` keeps the step on it: the step then reads only what is in view, or scroll inside it with app.swipe first); now on TV.Main, so the search stopped there``. `app.press` stops the same way. A scroll search stops after two swipes in a row that move nothing on screen. A screen that does not scroll, or whose only change is a ticking text or a carousel turning by itself, is not swiped dozens of times before the step fails.

Several elements may carry one `testID`, such as the rows of a list. A check with `text` reads the one a person sees that says it, so `{ testId: row, text: "Beta" }` passes on the second row without `nth`; when none does, the failure lists what they say: `"#row" says "Alpha", not "Gamma" (2 elements carry testID row and none in view says it; they say "Alpha", "Beta")`. A check with nothing to tell them apart by (`enabled` or `value` alone) reads the first one a person sees: one scrolled out of the window or covered by another view is passed over, and the case warns that several carry it. Give `nth` to read another.

### `app.dump`

Prints the screen as it is at that step, and the case goes on. Use it while you write a case, to see what a screen holds halfway through a flow without making the case fail there.

```yaml
- app.press: "#deposit-button"
- app.dump
- app.dump: { points: true }   # each element's center as @x,y, for a drag with from and to
- app.dump: { verbose: true }  # a listing over 120 elements whole, in the answer too
- app.dump: { all: true }      # what is hidden too: a screen behind, a closed drawer
```

The case's answer prints each dump under the case, whether it passed or failed (with `--on` and `brief`, each dump is one line under the case that names its steps and the file that holds its listing, under the run's `--out` folder or `.lynkeus/dumps/`): the whole listing as `--verbose` gives a failure's screen (the route, the layers over it, each element with its testID, text and state), then the requests the app made since the dump before it, or since the case began. On Lynkeus FastSim, a request to a host it does not reach is listed as `never sent`. Without `brief` the listing is kept in that same folder too, and the answer names the file, so one cut short by a terminal or an MCP client is still there to read whole. It waits for the app to be quiet for a moment first and never scrolls, so it cannot close a sheet or leave the screen as the search of a check can. It takes no other key. Remove it once the case is written: it checks nothing.

A check for a text no screen has (`app.see: "__dump__"`) gave the same listing before, at the cost of a failed run and a scroll search each time.

### `app.nav`

Jumps straight to a route, then waits for the route and for the app to settle. This is a teleport, not a user action: use it to get to where the test starts.

```yaml
- app.nav: Settings.Main
- app.nav: { route: Checkout.Confirm, params: { id: "abc" } }
```

| Parameter | Type | Meaning |
|---|---|---|
| `route` | string | The route name. A plain string value is the route. |
| `params` | object | Optional. The route's params. `{ screen: Inner }` opens a nested screen of a navigator route, as React Navigation takes it. |

A screen that lives inside a nested navigator (a tab of a tab navigator, say) can be named on its own: `app.nav: ProfileSettings`. React Navigation cannot reach a screen of a navigator that is not mounted yet, so Lynkeus goes through its parents, `Settings` here. It knows them from the path a run last saw the screen at, and otherwise from the route graph (`lynkeus map build`). When it knows neither, the agent says which navigator is missing instead of timing out.

The step waits for the screen it lands on: the innermost `screen` in the params, or the route itself. A navigator's own name, such as `app.nav: Settings`, counts as reached as soon as the focused screen is inside it.

### `app.back`

Closes an open drawer, menu, sheet or modal first; with none open, pops the current route. A sheet closes by a tap beside it, so one that a tap beside does not close stays, and the route pops. It takes no value.

```yaml
- app.back
```

### `app.requests`

Marks a point in the app's requests by hand.

```yaml
- app.requests: mark
- app.press: "#refresh"
- app.press: "#confirm"
- app.see: { request: "POST /api/refresh" }
```

A `request` condition normally counts only what the app asked for after the previous acting step began. `app.requests` marks further back: the mark holds until a step has looked for a request, so a request made several steps earlier still counts.

The same window holds for `absent: true`: `app.see: { request: "GET /api/membership", absent: true }` after a press says the press caused no such request, not that the screen never made one. A request the screen made as it opened, before the press, is outside the window and the check passes. It passes with a warning that names the earlier request. To check a whole visit, put `app.requests: mark` before the step that opens the screen.

### `app.call`

Runs a command the app registered with `qa.register`. See the [Agent API](/reference/agent-api/).

```yaml
- app.call: { command: reset }
- app.call: { command: setFlag, params: { name: new-checkout, on: true } }
- app.call: { command: stores, params: { name: session }, expect: { loggedIn: true }, as: session }
```

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `command` | string | required | The command's name. |
| `params` | any | | What to pass to it. |
| `expect` | object | | Paths into the answer and the value each must have. Values are compared as text. `null` means the path must be empty. The call is repeated until the answer matches or the time is up. |
| `as` | string | | Keep the answer under this alias, for [references](#references). |
| `timeoutMs` | number (ms) | `3000` | How long `expect` has to become true. |

An app registers its commands as it starts. Within 5 seconds of the app attaching (a launch, a relaunch), a command it has not registered yet is asked for again until it is there; after that, or in a release bundle that never registers it, the step fails at once and lists the commands the app did register. So a misspelled or removed command cannot pass a run. A command only one platform registers goes in an `on:` block (`has:<command>`).

A case that calls a command the app's source never registers fails before its first step, in a run and in `--dry-run`: `the app registers no command X (its source registers a, b, …)`. Lynkeus reads the `qa.register` calls in the app's tracked files, and in a run also the commands the app said it has. When a name is built at run time (`qa.register(name, …)` in a loop), the source cannot say, so the check is skipped.

The exception is a command of Lynkeus's own called through `app.call` (`clock`, `netmock`, `record`, `screenshot` and the like) on a host without it: that is `unsupported`.

`stores` is the agent's own command, so the app never registers it. Without `params: { name }` it answers only the names of the stores the app observes with `qa.observe(name, store)` (`{ stores: [session, cart] }`). An `expect` on a store's fields with no name could never match, so a run and `--dry-run` both fail that step and say how to name the store. When a run's `expect` on `stores` misses, the failure lists the stores the app observes.

### `app.relaunch`

Starts the app again. It takes no value. What the app stored (MMKV, AsyncStorage, the keychain) survives it, as on a device; only a host started again starts with none: a headless one (`--host-command` without `--keep-hosts`), or a Lynkeus FastSim host that does not keep storage across the relaunch (the case then warns that checks about saved state after the relaunch prove nothing).

```yaml
- app.relaunch
```

| Where | What happens |
|---|---|
| A simulator or emulator | The app is terminated and launched again (`simctl launch --terminate-running-process`, `am force-stop` and the launcher), and the step waits for it to attach. It needs `app` in `lynkeus.config.json`. |
| A host the run started for the case (`--host-command`, `host_command`) | The host is stopped and started again, the way the case's own host was started. |
| A headless host the run keeps for its cases (`--host`, `--on headless`, `--keep-hosts`) | The app is mounted again in the same process, keeping its stored data: the rest of the host's mocked native state is wiped, the app's own `reset` command is not run, and what the app keeps at module scope stays. It takes about 100 ms instead of the 2 to 3 s of a new host. A host that cannot reset is started again. |
| Any other host (headless) | The app is mounted again from scratch (the agent's `reset`), keeping its stored data, with the rest of the host's mocked native state wiped. A host that cannot do that answers `unsupported`. |

The case's mocks stay. Where the relaunch starts a new process (a Simulator or emulator, a host started again), the runner sets them again as soon as the app attaches; a rule with `times` starts its count again. A host the run starts again (FastSim, headless) gets them as it starts, so they answer the app's first request too; on a Simulator or emulator a request the app sends as it starts can get there before them. The config's `nativeMocks` are sent again too.

Before the first step, a case on a simulator or emulator also relaunches the app by itself when a view the app did not draw covers it: iOS's Save Password prompt left after the case before signed in, a permission prompt, an alert left open. The case's result carries a warning that says so, and says when the view came back after the relaunch, which means the launch itself shows it.

A prompt another process draws (iOS's "Open in …?", some permission prompts) cannot be read or pressed, and leaves the app inactive while its screen still answers. A case that finds the app inactive when it first reads or touches the screen fails and says so, instead of passing on what nobody can see; one that ends inactive carries a warning. `setup` says it too.

### `app.notification`

A push notification the person taps, for the screens an app opens only from one (a reward, a reply, a promotion). The app gets what the tap hands it, in the shape each notification library's native code builds, and its own handler decides where to go.

```yaml
- app.notification: { title: "You got $5", data: { action: "cash_reward", amount: "5" } }
- app.wait: Cash.SuccessReward
```

| Key | |
|---|---|
| `data` | The payload's custom keys, the ones the app's handler reads. React Native Firebase gets each value as text, as FCM carries data. |
| `title`, `body` | The notification's text. |
| `url` | A link the notification carries: the app gets it as the OS hands a link (Linking's `url` event); with `cold`, it is the URL the app launches with. |
| `id` | The notification's id; one is made up when absent. |
| `cold` | `true`: the tap launches the app. |

The libraries are `@react-native-firebase/messaging`, `expo-notifications`, `@notifee/react-native` and `@react-native-community/push-notification-ios`.

| | Where | What happens |
|---|---|---|
| Without `cold` | Every target | The agent inside the app raises each library's open event where it listens: `onNotificationOpenedApp`, `addNotificationResponseReceivedListener`, `onForegroundEvent` with `EventType.PRESS`, the `localNotification` event (iOS). The step answers which libraries heard it, and fails when none did: an app subscribes when that code runs, often after a sign-in. An app the case sent to the background (`app.appstate`) comes back to the front first. |
| `cold: true` | Headless, Lynkeus FastSim | The host keeps the notification for the next launch and the app starts again, as with `app.relaunch`. Each library's initial-notification call (`getInitialNotification`, `getLastNotificationResponse`) answers it once. |
| `cold: true` | Simulator, emulator, phone | `unsupported`: the OS opens an app from a notification only when a person taps one it delivered. |

`lynkeus os notification` does the same outside a case. `lynkeus os push` is different: it shows a notification on a Simulator and opens nothing.

### `app.run`

Runs a flow: a JSON file of steps, as `lynkeus run` replays it.

```yaml
- app.run: login.json
- app.run: { flow: login.json, vars: { phone: "1155550123" } }
```

| Parameter | Type | Meaning |
|---|---|---|
| `flow` | string | The flow file, relative to `cases.flows` (default `flows`). A plain string value is the flow. |
| `vars` | object | Optional. The flow's variables. |

When a step of the flow fails, the case's error names it the way it names a macro's step, inside whatever macro ran the flow: `in app.passcode step 1/2 app.run {…}, in keypad.json step 3/3 waitFor {…}: …`.

A flow's `{ "launch": { "clean": true } }` step runs the app's `reset` and starts the app again. On a FastSim host the host starts it itself, so the step needs no `appId` (an `appId` there is ignored); on the headless host the reset is the fresh start. Only a Simulator, emulator or phone launches by id: the step's, the flow's, `--app` or the one the agent said.

### `app.event` and `app.events`

Assert on, or clear, what the app told its analytics.

```yaml
- app.events: clear
- app.press: "#sign-up"
- app.event: signup_started
- app.event: { name: signup_completed, props: { method: email } }
- app.event: { name: signup_failed, absent: true }
```

`app.events` empties the app's event buffer, so that later assertions see only what happens next.

`app.event` asserts that an event was reported. It is `app.see` with an `event`, and takes the same `props`, `absent` and `timeoutMs`.

| Parameter | Type | Meaning |
|---|---|---|
| `name` | string | The event's name. A plain string value is the name. |
| `props` | object | Optional. Properties the event must carry. |
| `absent` | boolean | Optional. Assert that no such event was reported. |

### Any other Lynkeus command

Any other `app.<name>` runs the Lynkeus command of that name, with or without its `os` prefix: `app.mock` is `lynkeus mock`, `app.network` is `lynkeus os network`, `app.deeplink` is `lynkeus os deeplink`. Three of them answer what a person would do outside the app: `app.biometrics` a Face ID or fingerprint prompt, `app.scan` a code in front of the camera, `app.gallery` a photo picker. Which hosts can do each one is in the [CLI reference](/reference/cli/).

```yaml
- app.deeplink: "myapp://pay/abc"
- app.appstate: background
- app.network: "off"
- app.clock: { now: "2027-01-01T00:00:00Z" }
- app.clock: { advance: 5000, settle: true }
- app.mock: { route: "GET /api/orders", status: 500 }
- app.mock: clear
- app.idle
```

The value becomes the command's arguments:

| Value | Becomes |
|---|---|
| Nothing | The bare command. |
| A string that names one of the command's switches | That switch: `app.mock: clear` is `lynkeus mock --clear`. |
| Any other string or number | The first argument. |
| A list | The arguments, in order. |
| An object | Keys that name an argument fill that argument. Every other key is a flag: `true` sets a switch, `false` and `null` leave it out, a list repeats the flag. |

In an object, the keys `target`, `request`, `route`, `url`, `state` and `text` also stand for the command's first argument, whatever the command calls it. Six flags have a longer spelling you can use instead: `within` for `in`, `timeoutMs` for `timeout`, `delayMs` for `delay`, `durationMs` for `duration`, `holdMs` for `hold` and `advanceMs` for `advance`.

A key that names neither an argument nor a flag of the command fails the step with `<command> has no <key>`. A name that is no Lynkeus command and no macro fails with `app.<name> is not a step`. `lynkeus case run --dry-run` reports both without running anything, and lists every case's steps as a run counts them, each macro opened into the steps it stands for, with the `{{param.*}}` the case passed filled in.

The arguments and flags of each command are in the [CLI reference](/reference/cli/). Commands marked headless there work only on the headless host; on a device the step is reported as `unsupported`.

### Mocked answers

`app.mock` answers a request in place of the server, on the headless host and on a device alike. The same keys as the command's flags apply: `route`, `status`, `body`, `delay`, `times`, `sticky`, `lost`, `hold`, `release`, `patch`, `remove`, and `socket`, `message` and `drop` for a WebSocket.

It answers HTTP requests, the ones the app sends through `fetch` or `XMLHttpRequest`. A WebSocket is not one of them: a rule for a socket's endpoint (Action Cable's `/cable`, a Socket.IO or GraphQL subscription URL) never matches. On a device and on FastSim the socket reaches its server; the headless host keeps every socket silent, open with no messages. When a rule never matches and the app depends on a WebSocket client, the warning says so.

To control what a socket brings the app, name the socket instead of a route. `socket` is a part of its URL and `message` a part of the message's text, as the server sent it; each is a regular expression when it starts with `^`. Without `message`, every message of that socket matches.

```yaml
- app.mock: { route: "GET /api/user", patch: { plan: "free" } }
- app.mock: { socket: "/cable", message: "user_updated", drop: true }   # the push that would undo it
- app.mock: { socket: "/cable", message: "order", hold: true }          # until app.mock: { release: true }
- app.mock: { socket: "/cable", patch: { message: { status: "paid" } } }
```

`drop` keeps matching messages from the app, `hold` keeps them until `release` (with `socket`, only that socket's), and `patch` and `remove` change the JSON of a message as they do an answer's; a message that is no JSON object arrives unchanged. `times` limits how many it takes. What the app sends is left alone, and no message is made up: to push one, have the backend send it. After `app.relaunch` the rules are given again once the app attaches, so the first messages of a socket opened at start can arrive before them. A rule that took nothing is named after the run, with how many messages came on its socket.

A `route` matches a request whose path and query contain it, or, when it starts with `^`, is a regular expression on them (`GET ^/api/user$` is that path alone). Wildcards work as in [`app.wait`](#appwait): `*` stands for one path segment or part of one and `**` for any number of segments, so `POST /api/steps/*/complete` matches whatever id sits in the middle. A route that ends in `$` without starting with `^` is refused when the case is read, as it would match nothing: the error gives the two routes it may mean.

`times` is how many requests the rule answers, a whole number from 1. Leave it out for a rule that answers every matching request. `times: 0` is refused, in a run and in `--dry-run`, because such a rule would answer nothing. A rule that never matched is named after the run with the likely reason: its `times`, a native HTTP client the rules do not answer, or a reset or relaunch between the mock and the request.

A rule a case sets lasts until the case ends, on every target: an app reset inside the case, such as a sign-in macro that calls the app's `reset`, keeps it. Each case starts and ends with no rules.

The `app.mock` steps a case starts with, before any other step that reaches the app, answer from the app's very first request on a host the run starts for the case (Lynkeus FastSim, or a headless host per case): the run gives them to the host as it starts, before the app loads, so a request the app sends while it loads is answered too. On a Simulator, an emulator or a host the run keeps for several cases, they are set once the app attaches, after what it asked for at launch. A mock under `on:`, with a `{{…}}` value, or after another step is set when its step runs. (A rule set by hand with `lynkeus mock` is still dropped by an app reset on a host unless it is `--sticky`.)

```yaml
- app.mock: { route: "GET /api/orders", status: 500 }
- app.mock: { route: "GET /api/orders", body: "[]", times: 1 }
- app.mock: { route: "POST /api/checkout", lost: true }
- app.mock: clear
```

To change one field of a real answer and keep the rest, patch it. The request reaches the server, and the object is merged into the JSON body of its answer before the app reads it:

```yaml
- app.mock: { route: "GET /api/user", patch: { can_serve: "no" } }
- app.mock: { route: "GET /api/user", patch: { data: { limits: { daily: 0 } } }, times: 1 }
```

Objects merge key by key, so a nested field is reached by nesting. Any other value, a list or `null` included, replaces what was there. To change the server's list without writing it whole, put `{ $add: [...] }` or `{ $remove: [...] }` in its place: `patch: { items: { $add: [{ id: "x1" }] } }` keeps the items the server sent and adds one. The server's status and headers stay. A patch cannot go with `status`, `body`, `delay`, `lost`, `hold` or `release`. The agent applies it inside the app, wherever it runs (a device, FastSim, the headless host), so it needs `lynkeus-agent` 0.7.7 or later; an older agent answers that it predates `mock --patch`. A request a patch changed is marked `patched` in the request log. A patch that matched requests and changed none (the answer was not a JSON object, or a mock had answered it) is a warning after the case, with the reason; one that never matched is reported as any other rule is. Both are said under the case's line in `case run --on`, and a patch that never matched is among the reasons of a failure.

A `null` in a patch sets the field to `null`; it does not take the field away. To take fields out of the answer, list them in `remove`, as dotted paths (a list item by its index). It works with or without a `patch`, and runs after the merge:

```yaml
- app.mock: { route: "GET /api/session", remove: [user] }
- app.mock: { route: "GET /api/cart", patch: { coupon: "SPRING" }, remove: [items.0, totals.discount] }
```

A path the answer does not have is left alone. An answer that is a list at its top takes `remove` alone (`remove: ["0"]` drops its first item); a `patch` cannot merge into a list. `remove` needs an agent that knows it: an older one fails the step, saying it predates `mock --remove`.

To keep a loading state on screen, hold the request, check the screen, then release it:

```yaml
- app.mock: { route: "GET /api/orders", hold: true }
- app.press: "#refresh"
- app.see: "#orders-spinner"
- app.mock: { release: true }
- app.see: "#orders-list"
```

With `lost: true` the request is sent and reaches the server, and only its answer is lost: the app sees a failed request, as after a dropped connection, and the server has acted on it. Use it to check what the app does when it cannot know whether a payment went through.

A request that a mock answered, or lost, is marked `mocked`. The app's request log and trace carry the mark, `lynkeus requests` and `lynkeus trace` print `(mocked)`, and the evidence of a failed case says `(mocked)` on that request. The reasons a failed case prints read only what the server answered, so a 500 your own step made is not reported as a backend error. The agent marks the answers of its own mocks; a layer below it, such as the headless host's network, marks its answers with the response header `x-lynkeus-mocked`.

A rule that not every case needs, such as one a sign-in macro sets, takes `optional: true`: when nothing matches it, there is no warning. It works on a `socket` rule too.

Without it, a rule that no request matched by the end of the case is a warning in the case's result, with what the app asked the network for after the case's first mock: `mock rule GET /v1/feed.json never matched; GET /v1/api.json went to the network`. The path is usually a little off; `lynkeus requests` lists what the app really asks for. The warning names the part that differs: a request with the rule's path but another method, a rule that names a host (rules match the path and query only), or a request the rule fits that the app sent before the rule was set (`the app asked for GET /api/config before the rule was set`), typically at launch or after a relaunch, before a later step added the mock. A rule's path matches a request whose path contains it, and a trailing slash on either side is ignored: a route copied from a device as `/v1/eligibility/` still matches `/v1/eligibility?eligible=true` on the headless host. Since 0.7.7, a device records a request's URL as the app wrote it. React Native's URL polyfill used to add a slash and write the query twice.

### What the keychain holds when the app starts

An app that keeps a session in the keychain (`react-native-keychain`), such as a sign-in SDK that restores its user from the tokens it saved, reads it as it starts. To begin a case with that session already there, put the items in the keychain with the host's `keychain` command, then relaunch so the app reads them:

```yaml
- app.call: { command: keychain, params: { set: { session-token: "eyJhbGciOi…", session-refresh: "r-123" } } }
- app.relaunch
```

`set` maps a service (the `service` option the app passes to `getGenericPassword`) to its password, or to `{ username, password }`. `null` takes a service out. The answer lists the services the keychain holds. A library that builds the service from a key of its own writes it its way (`auth:token` may become `auth-token`): use the service the app passes, which its storage adapter shows.

The items are the app's storage: a relaunch keeps them and the reset between cases empties them. The headless host has the command, and so does a Lynkeus FastSim kit that lists it; on a Simulator, an emulator or a phone, whose keychain belongs to the device, the step is `unsupported`. What the app sends to restore the session (a token refresh, the user it loads) needs `app.mock` rules of its own, set before the relaunch. After a relaunch that starts a new process the runner sets them again once the app attaches, so hold the request that must wait for a later step (`hold: true`, then `release: true`).

## Steps that prepare and read the backend

### Fixtures

Any step whose verb is not `app.*`, `assert`, `exec` or a macro is a **fixture**: a piece of backend preparation your project defines. Lynkeus sends the step to the command in `cases.fixtures` as one JSON line and reads one line back. The protocol is described in [Fixtures](/guides/fixtures/).

```yaml
setup:
  - create_user: { as: u, name: "Ana" }
  - give_points: { user: u, points: 25 }
```

| Parameter | Type | Meaning |
|---|---|---|
| `as` | string | Keep the fixture's answer under this alias. It is not sent to the fixture. |
| Anything else | any | Sent to the fixture as its params. |

Parameters named in `cases.refs` are rewritten before they are sent. With `"refs": { "user": "user_id" }`, `user: u` reaches the fixture as `user_id`, read from what the step with `as: u` answered. A part of an answer works the same way: `user: p.user` reads `user_id` from the `user` object that `as: p` kept, as `{{p.user.user_id}}` would, and when that part is the id itself (`user: p.owner_id`), it is sent as it is. A step that names no `user` gets the `user_id` of the latest answer that had one, listed in the request's `implied`; `user: false` sends none.

A fixture that answers `"ok": false` fails the step with its `error`. A case that names a fixture the fixtures command did not list is refused before anything runs.

A fixture is not kept to `setup`. Put one between two app steps and it runs at that point: it moves the backend on while the app is on a screen, such as approving an application the app shows as pending. The app sees the change once it asks the backend again, after a refresh, with the screen opened again or after `app.relaunch`. `assert` and `exec` work in `steps` the same way.

```yaml
steps:
  - app.wait: Application.Pending
  - approve_application: { user: u }
  - app.press: "#refresh"
  - app.wait: Application.Approved
  - assert: { user: u, path: application.status, equals: approved }
```

### `assert`

Reads the backend through the `inspect` fixture (or the one named in `cases.inspect`) and checks one path of its answer.

```yaml
- assert: { user: u, path: points, equals: 25 }
- assert: { user: u, path: orders.0.status, equals: paid }
- assert: { user: u, path: orders.*.id, includes: "ord_" }
```

| Parameter | Type | Meaning |
|---|---|---|
| `path` | string | Required. Where to look in the answer, with dots: `orders.0.status`. A number indexes a list. `list.*.field` collects `field` from every item of the list. `list.length` is how many items the list holds (and a text's length): `{ path: accounts.length, equals: 2 }`. |
| One matcher | | Required. See the table below. |
| `timeoutMs` | number | Keep reading the backend, every half second, until the value holds or this many milliseconds have passed. For a change the backend books a moment after the app shows it, such as a credit a background job writes. Without it the assert reads once. |
| Anything else | any | Sent to the `inspect` fixture as its params, after `cases.refs`. |

| Matcher | Passes when the value |
|---|---|
| `equals: x` | Equals `x`. Numbers are compared as numbers, everything else as text. |
| `near: x` | Is a number within 0.01 of `x`. |
| `gte: x` | Is a number greater than or equal to `x`. |
| `lte: x` | Is a number less than or equal to `x`. |
| `includes: x` | Contains `x` as text. For a list: some item contains it; when `x` is an object, some item has those fields with those values (`includes: { id: 3, state: paid }`). `contains: x`, the word `app.see` uses, means the same. |
| `matches: "regex"` | Matches the regular expression. `(?i)` at its start ignores case: `"(?i)paid"`. A list or an object is matched as its JSON (`["usd","eur"]`, `{"state":"approved"}`). |
| `present: true` | Exists. |
| `absent: true` | Does not exist. |

The fixture also receives `section`, set to the first segment of `path`, so a server that builds its answer part by part needs to build only that part. Asserts in a row that ask for the same thing read one answer.

A failed assert reports the value it found: `points is 20`. With `timeoutMs` it also says how many times it read: `points is 20 (read 11 times in 5000 ms)`.

### `exec`

Runs a shell command, in the folder of the configuration file that declares `cases`. It fails the step when the command exits with an error, and gives up after 120 seconds.

```yaml
- exec: "bin/rails runner 'Job.drain'"
- exec: { run: "bin/issue-token --json", as: token }
```

| Parameter | Type | Meaning |
|---|---|---|
| `run` | string | The command. A plain string value is the command. |
| `as` | string | Optional. Keep the command's output under this alias. If the output contains a JSON object, the alias holds that object. Otherwise it holds `{ out: "<the output>" }`. |

## Sections

A long case can open each part of its `steps` with a comment that starts with a number:

```yaml
steps:
  # 1 Sign in with the right PIN
  - app.type: { text: "1234", testId: pin }
  - app.see: { route: Home.Main }

  # 2 A wrong PIN
  - app.back
  - app.type: { text: "0000", testId: pin }
  - app.see: { text: "Wrong PIN" }
```

The comment is the section's name: `3 A wrong PIN`, or `2b …` for a part of section 2. Every step after it, up to the next numbered comment, belongs to that section. Other comments are notes and do not open one. A step before the first numbered comment has no section, and neither has any step of `setup`.

Nothing about how a step runs changes. A report groups the steps of the case by section, and `lynkeus case status` and the status line of `case run` say which section each case is in. In the run file, each step carries it as `heading` (`3 A wrong PIN`). Number the sections the way `expected` numbers what must be true, so a reader can match one to the other.

## Conditions with `on:`

One case runs on a simulator and on the headless host. Where only one of them needs a step, wrap it in `on:` with the steps under `do:`. Everywhere else the steps are skipped.

```yaml
steps:
  - app.press: "#scan-id"
  - on: device
    do:
      - app.press: "364,84"
  - on: headless
    do:
      - app.scan: "ID-123"
```

| Condition | Holds when |
|---|---|
| `device` | The app runs on a simulator, an emulator or a phone. |
| `headless` | The app runs on the headless host, in Node. |
| `fastsim` | The app runs on a Lynkeus FastSim host. |
| `host` | The app runs on either host, headless or FastSim. |
| `ios` | The app runs on the iOS Simulator. Never on a host, even one that lays out for iOS. |
| `android` | The app runs on the Android emulator or an Android phone. Never on a host. |
| `fastsim:ios`, `fastsim:android` | The app runs on a FastSim host for that platform. |
| `headless:ios`, `headless:android` | The app runs on the headless host, laying out for that platform. |
| `platform:ios`, `platform:android` | The app reports that platform, wherever it runs: a device or either host. |
| `has:<command>` | The app registered that command, as `lynkeus hello` lists them. |
| `!<condition>` | The condition does not hold: `!ios`, `!has:reset`. |

The platform names mean what they mean in a case's `targets:`: `ios` is the device, `fastsim:ios` the FastSim host. A step such as `exec: xcrun simctl …` under `on: ios` therefore never runs on a host.

`do` takes one step or a list of steps, and a step in it may be another `on` block. A step inside nested blocks runs only where every condition around it holds:

```yaml
steps:
  - on: platform:ios
    do:
      - on: device
        do: { exec: "xcrun simctl privacy booted grant photos com.example.app" }
      - on: host
        do: { app.call: { command: grantPhotos } }
```

An entry with `do` and no `on` is refused, and so is a condition Lynkeus does not know. `--dry-run` checks both, in the case and inside the macros it calls, before anything runs.

Before 0.7.7, `ios` and `android` held wherever the app reported that platform, the headless host and FastSim included. Write `platform:ios` for that meaning. When `ios`, `android` or `device` holds on no target of a run that had FastSim or the headless host, the run ends with a line naming the condition, how many steps it skipped and in which cases, so a block that never ran does not pass unnoticed.

Before 0.7.7, `headless` also held on FastSim. FastSim draws natively, with real layout, so a step written for the Node host (a text control that stands in for a native one) does not belong there; write `host` for a step both hosts need.

## References

A value can refer to something that is only known when the case runs, written between double braces.

| Reference | Value |
|---|---|
| `{{alias.path}}` | A path into what the step with `as: alias` answered. `{{u.user_id}}`, `{{order.items.0.sku}}`. |
| `{{alias}}` | The whole answer, as JSON inside a longer text. A name no step kept stays as written. |
| `{{random.letters}}` | Six random lowercase letters. |
| `{{random.digits}}` | Six random digits. |
| `{{random.letters.name}}`, `{{random.digits.name}}` | The same, drawn once per case under `name`: every use in the case gives the same value. |
| `{{env.NAME}}` | The environment variable `NAME` of the process running the case. |
| `{{matrix.key}}` | This run's value of a [matrix](#matrix) input. |
| `{{param.x}}` | Inside a [macro](#macros): what the case passed as `x`. |

```yaml
setup:
  - create_user: { as: u, email: "qa-{{random.letters}}@example.com" }
steps:
  - app.deeplink: "myapp://dev-login?user={{u.user_id}}"
  - app.see: { text: "{{u.name}}" }
```

Three rules apply:

- A value that is exactly one reference keeps its type: `points: "{{u.points}}"` sends a number if the answer held a number. Inside a longer text, the reference becomes text.
- A reference to nothing fails the step: `{{u.email}} is empty`.
- A reference to an alias no step created fails with ``no alias 'u' (add `as: u` to the step that creates it)``.

Each `{{random.letters}}` or `{{random.digits}}` draws a new value where it is written, so two uses in one case differ. To type a value and check for it later, give it a name after the kind:

```yaml
steps:
  - app.type: { text: "Trip {{random.letters.title}}", target: "#title-input" }
  - app.press: "#save"
  - app.see: { text: "Trip {{random.letters.title}}" }
```

The name holds for the whole case, macros included, and a new case draws again. `{{random.letters.title}}` and `{{random.digits.title}}` are two values.

Random values are new on every run. With the environment variable `LYNKEUS_SEED` set to anything, each case draws the same values every time, and different ones from the case beside it. That is what comparing two runs' screens needs.

:::note[Since 0.3.0]
`LYNKEUS_SEED` arrived in version 0.3.0.
:::

## Matrix

A case that should run over several inputs declares them in its frontmatter. It then runs once per combination.

```md title="cases/signup.md"
---
id: signup
title: "Sign up in {{matrix.locale}} with {{matrix.login}}"
matrix: { locale: [en, fr], login: [phone, email] }
---
setup:
  - create_user: { as: u, locale: "{{matrix.locale}}" }
steps:
  - app.press: "#login-with-{{matrix.login}}"
```

This file runs four times. Each run is named after its combination: `signup[locale=en,login=phone]`, `signup[locale=en,login=email]`, and so on.

`{{matrix.key}}` is replaced everywhere in the file, the frontmatter included, before the file is parsed. A `{{matrix.key}}` that is not in the matrix is refused.

Inputs that go together are objects: `matrix: { case: [{ country: peru, button: "#a" }, { country: chile, button: "#b" }] }`, read as `{{matrix.case.country}}`. The runs are named by the first value of each (`signup[case=peru]`), or by its place in the list when two share it.

## Macros

A **macro** is a step of your own: a name, and the steps it stands for. Macros live under `cases.macros` in `lynkeus.config.json`, so every case of the project can use them.

```json title="lynkeus.config.json"
{
  "cases": {
    "macros": {
      "app.login": [
        { "app.call": { "command": "reset" } },
        { "app.deeplink": "myapp://dev-login?user={{param.as.user_id}}" },
        { "when": "wait", "do": { "app.wait": "{{param.wait}}" } }
      ]
    }
  }
}
```

A case then uses it like any other step:

```yaml
setup:
  - create_user: { as: u }
steps:
  - app.login: { as: u, wait: Home.Main }
```

### Parameters

Inside a macro, `{{param.x}}` is what the case passed as `x`. A parameter whose value is the name of an alias is that alias, so with `as: u`, `{{param.as.user_id}}` is the user's id. A dotted name is that part of the alias: when a fixture answered the user one level down (`{ user: { user_id } }` kept as `p`), `as: p.user` passes the user. When the case passes a plain value instead of an object, it is `{{param.value}}`.

### Conditional entries

An entry of a macro is either a plain step, or an object with `do` and one or more conditions:

| Key | Runs the step when |
|---|---|
| `when` | The condition holds. A list means all of them must hold. |
| `unless` | The condition does not hold. A list means none of them may hold. |
| `on` | The host matches, as in [Conditions with `on:`](#conditions-with-on). |

`do` holds one step or a list of them, as in a case:

```json
"app.closeDrawer": [{ "on": "headless", "do": [{ "app.press": "#drawer-backdrop" }] }, { "on": "device", "do": { "app.swipe": { "direction": "left" } } }]
```

`on` takes every condition a case's `on:` block takes, `has:<command>` and `!` included. That is how a macro calls an app command only the builds that register it have:

```json
"app.signedIn": [
  { "on": "has:session", "do": { "app.call": { "command": "session", "params": { "user": "{{param.user}}" } } } },
  { "on": "!has:session", "do": [{ "app.type": { "target": "#email", "text": "{{param.user}}" } }, { "app.press": "#sign-in" }] }
]
```

A case that calls a command the app's source never registers fails before its first step. A call inside any `on` entry is left out of that check, as it may not run on every target; if it runs where the command is missing, that step fails.

A `when` or `unless` condition is written one of three ways:

| Condition | Holds when |
|---|---|
| `wait` | The case passed the parameter `wait`, with a value other than `false`, `null` or `none`. |
| `method=phone` | The case passed `method` with exactly that value. |
| `ran:create_user` | A step with that verb has already run in this case. |

For reports, timing and requests, a macro is one step of the case. A request it waits for counts from its first action on, not only from its last. When one of its own steps fails, the case's failure starts with that step, through any macro it calls: `in app.login step 2/4 app.press #submit: …`.

## Interruptions

An **interruption** is something the app may put in the way of any step: a lock screen, a consent sheet, a rating prompt. `cases.interruptions` names each one and the steps that get past it, so cases do not have to.

```json title="lynkeus.config.json"
{
  "cases": {
    "interruptions": [
      { "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }
    ]
  }
}
```

| Key | Type | Meaning |
|---|---|---|
| `see` | target | When this element is on screen, the interruption is in the way. A target string (`"#unlock-keypad"`, `"Not now"`), or `{ "testId": … }` or `{ "text": …, "contains"?: true }` (with `contains`, any element whose text holds it). A list in another shape is refused before the run, with the shape it takes. |
| `do` | list of steps | The steps that get past it. Macros are allowed. |
| `unless` | string | Optional. A regular expression, matched without regard to case against the words the step shows: its targets, texts, testIDs and typed text, never the routes or the requests it names. It matches anywhere in them, so `pin` also catches `#spinner` and `pin_code`; `\bpin\b` is the word alone (a `-` ends a word, a `_` does not). A step that matches is about the interruption itself, and is left alone. |

The runner checks for interruptions before a press, a type, a swipe or a see, at every look an `app.wait` takes (about once a second), and once more right after any `app.wait` ends, whether it waited for a route, a request or a time. A wait is where a sheet a screen opens on arrival shows up most. It never checks while an interruption's own `do` steps run. If the steps in `do` fail but the interruption is gone anyway, the case goes on.

A step that names an interruption's `see` (`app.wait: "#unlock-keypad"`, a press on it) or whose value matches its `unless` is about it, and leaves it alone at every look. Whether an interruption runs therefore never depends on how soon it came up during a wait. Mind what `unless` matches: `"unless": "pin"` also matches a wait for `Profile.ChangePin`.

Each time an interruption runs, the case's output has a line for it:

```text
  ⤷ cases.interruptions[0] (#unlock-keypad) was on screen: ran app.unlock
```

A step that fails says, after its error, which interruption ran during it, or which one was on screen and left alone and why (`this step names it`, `this step's words match its unless /keypad/`).

## Retries

A case that fails runs once more before it counts as failed. One that passes the second time is reported as passed on retry. `case run --once` turns the second chance off. A case with result `unsupported` is not retried.
