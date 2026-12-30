---
title: Writing cases
description: Write a test as a case file, reuse values between steps, define steps of your own, and run one case or a whole suite.
---

A **case** is one test, written as a markdown file a person can read top to bottom: what has to exist, what the user does, and what must be true afterward. The same file runs on a simulator, an emulator and the headless host.

This guide covers the format in practice. For every step and parameter, see the [case format reference](/reference/case-format/).

## Before you start

- You can drive the app from the terminal. See [Driving the app](/guides/driving-the-app/).
- You know the testIDs and routes of the screens the test crosses. `npx lynkeus screen` prints them.

## Create the first case

`case init` writes a working starting point, so you begin from something that runs.

```bash
npx lynkeus case init
```

You should see:

```text
wrote cases/example.md
wrote cases/README.md
wrote cases/fixtures.mjs
added cases to lynkeus.config.json
next: `lynkeus case run cases/example.md --dry-run`, then make fixtures.mjs talk to your backend
```

`example.md` is a case to copy from. `README.md` is a short reference of the format. `fixtures.mjs` is a small server that prepares backend data, explained in [Fixtures](/guides/fixtures/).

Two other commands draft a case for you to finish:

```bash
npx lynkeus case here first-screen --host --write    # from the screen the app shows now, with checks that pass as it is
npx lynkeus case new settings-dark-mode --to Settings.Main --from Home.Main --write    # for a screen: the way there, the setup to pick from, the checks to write
```

`case here` reads the attached app's screen (`--host` starts the headless host for it) and writes a case that goes to that route and sees up to three things on it, so a project's first case runs green at once. `case new` prints the way to the screen. When one of your cases already gets there, it is that case's way: its setup and its steps up to the screen, under a comment that names the case, so a new case starts from navigation that already works. Otherwise it is the presses from `--from` (default `cases.start`, else the screen the app shows, else the first screen the navigator declares) as `map plan` knows them. When the start it picked has no known way and you gave no `--from`, it tries `cases.start` and then the first declared screen, and the draft's comment says which it used and why. With no case through the screen, the draft also lists, commented out, what is known to be on it: the testIDs its source writes, short texts runs saw there, and the presses that lead on from it. It also names, in one comment, the fixtures your server describes, because what state the case needs is your call. Without `--write` both print the case instead of saving it, and neither overwrites a file that is there.

## The shape of a case

```md title="cases/settings-dark-mode.md"
---
id: settings-dark-mode
title: "Settings: switching to dark mode"
description: >
  A user can switch the theme from Settings and the choice is shown as selected.
---
setup:
  - app.call: { command: reset }

steps:
  - app.press: "#settings-button"
  - app.wait: Settings.Main
  - app.press: "Dark"
  - app.see: { testId: theme-dark-selected }

expected: |
  The dark theme is marked as selected.
```

The file has two parts.

The **frontmatter**, between the `---` lines, names the case. `id` identifies it in every report; when you leave it out, the file name is used. `title` and `description` are for people.

To run one case in a language of its own, add `launch: { locale: es-AR }` to its frontmatter. It wins over the run's `--locale`, so one suite can hold cases written for different languages. The app starts in that language only on a host started for the case. A shared `--host`, a Simulator, an emulator or a phone keeps the language it has, and the case warns you.

The **body** is YAML with three keys:

- `setup` is what has to exist before the test begins. A setup step that fails stops the case.
- `steps` is what the user does and what you assert.
- `expected` is a sentence that says what the case proves. It is not executed.

Each step is one key and one value: `verb: value`. A step that fails stops the case.

The setup above calls `reset`, a command your app registers with `qa.register` to log out and clear its storage and caches. Starting every case from a clean app avoids the most common bug between tests: state left by the one before.

## Sections

A long case reads better in parts. Open each part of `steps` with a comment that starts with a number:

```yaml
steps:
  # 1 The right PIN opens Home
  - app.type: { text: "1234", testId: pin }
  - app.see: { route: Home.Main }

  # 2 A wrong PIN is refused
  - app.back
  - app.type: { text: "0000", testId: pin }
  - app.see: { text: "Wrong PIN" }
```

Every step after `# 2 A wrong PIN is refused`, up to the next numbered comment, is in section `2 A wrong PIN is refused`. Other comments are notes. A report groups the steps of the case that way, and a run's live status says which section each case is in. Number the sections the way `expected` numbers what must be true, so a reader can match one to the other. `case init`'s example is written this way.

## Steps that drive the app

Steps that start with `app.` are the terminal commands you already know.

| Step | Value |
|---|---|
| `app.press` | A target, or `{ target, within?, nth?, optional?, hold?, timeoutMs? }`. In place of `target`: `testId` or `text` |
| `app.type` | `{ text, target?, submit?, clear?, timeoutMs? }` |
| `app.swipe` | `{ direction, target?, distance? }` or `{ from, to }` |
| `app.wait` | A route, a target, a number of ms, `{ target, scroll?, enabled? }`, `{ anyOf: [target, ...] }` or `{ request, status? }` |
| `app.see` | A target, or `{ testId?, text?, route?, request?, event?, layer?, scroll?, absent?, timeoutMs? }` |
| `app.nav` | A route, or `{ route, params }` |
| `app.back` | No value |
| `app.call` | `{ command, params?, expect?, as? }` |

A target is spelled as on the command line: `#testId`, a text, an index or `x,y`. `within` is one too, written as a string (`within: "#cart"`, `within: Today`): it picks the match nearest that element, and an object there is an error.

Where a step takes `target`, it also takes `testId`, which is the same thing without the `#`. `app.press`, `app.type`, `app.swipe`, `app.wait` and `app.see` accept it. `app.press` takes `text` as well:

```yaml
steps:
  - app.press: { testId: settings-button }      # the same as target: "#settings-button"
  - app.press: { text: "Dark" }
  - app.type: { text: "ana@example.com", testId: email-input }
```

A text inside quotes of its own is always a text, never a route, an index or a `testId`. It matters most for `app.wait`, which reads a capitalized word as a route:

```yaml
steps:
  - app.wait: Next        # waits for a route called Next
  - app.wait: '"Next"'    # waits for the element that says Next
  - app.press: '"12"'     # the control labeled 12, not the element at index 12
```

The outer quotes are YAML's and the inner ones reach Lynkeus, so use one kind inside the other.

:::note[Since 0.3.0]
`testId` in place of `target`, `text` in `app.press`, `timeoutMs` in `app.type` and quoted targets arrived in 0.3.0. An earlier version refuses them with `press has no testId`, `app.press needs a target` or `type has no timeoutMs`, and keeps the quotes as part of the text.
:::

A few behaviors are worth knowing before you write many cases:

- `app.press` waits for the control to be there and enabled. With `optional: true` it presses only if the control is on screen, which suits a one-time prompt.
- `app.type` with a target taps that field first, once the field is there. A field that mounts a moment after its screen is given 5 seconds to arrive; `timeoutMs` changes that. `app.swipe` has no `timeoutMs`.
- `app.see` is an assertion. Everything it names must hold at once. It waits up to 3 seconds by default; `timeoutMs` changes that.
- `app.see` and `app.press` scroll to what they look for. You do not need a swipe before each element below the fold. `app.see` does not count what something covers, such as a row under the tab bar; `scroll: false` checks only what is already in view.
- `app.wait: { request: "POST /v1/orders" }` waits for the app to make that request and get a 2xx answer. Add `status` to expect another code.
- `app.call` runs a command the app registered with `qa.register`. `expect` checks fields of its answer.

Any other Lynkeus command is also a step, with its arguments by name: `app.mock`, `app.network`, `app.appstate`, `app.deeplink`.

`app.mock` answers a request in place of the server, so an error state is one line:

```yaml
steps:
  - app.mock: { route: "GET /api/orders", status: 500 }
  - app.press: "#refresh"
  - app.see: { testId: error-banner }
  - app.mock: clear
  - app.mock: { route: "POST /api/checkout", lost: true }    # sent; only the answer is lost
```

A route is a method and a path, with a query if it matters: `"GET /api/orders?page=2"`. It matches that path on any host, so it never holds the server's address. A full URL such as `"GET https://api.example.com/api/orders"` would match nothing, and the case is refused before it runs with the route to write instead.

With `lost: true` the request reaches the server, which acts on it, and only the answer is lost: the app sees a failed request, as after a dropped connection. That is the case to test when the app cannot know whether a payment went through. A request that a mock answered or lost reads `(mocked)` in the evidence of a failed case, in `lynkeus requests` and in `lynkeus trace`, and a failure is never blamed on the backend for an answer your own step made.

```yaml
steps:
  - app.type: { text: "ana@example.com", target: "#email-input", submit: true }
  - app.wait: { request: "POST /v1/session" }
  - app.see: { route: Home.Main, text: "Hello, Ana" }
  - app.see: { testId: error-banner, absent: true }
```

## Reuse values between steps: aliases and `{{…}}`

A step can keep its answer under a name, called an **alias**, with `as`. Later steps read from it with `{{alias.path}}`.

```yaml
setup:
  - create_user: { as: u, name: "Ana" }

steps:
  - app.deeplink: "myapp://dev-login?user={{u.user_id}}"
  - app.see: { text: "{{u.name}}" }
```

`create_user` here is a fixture: a step answered by your own backend tooling. See [Fixtures](/guides/fixtures/).

Three other sources are always available:

| Reference | Value |
|---|---|
| `{{random.letters}}` | Six random lowercase letters, new on every run |
| `{{random.digits}}` | Six random digits, new on every run |
| `{{env.NAME}}` | The environment variable `NAME` |

A value that is one reference keeps its type, so `{{u.points}}` stays a number. Inside a longer string it becomes text. A reference that resolves to nothing fails the step with `{{u.email}} is empty`, and an unknown alias fails with ``no alias 'u' (add `as: u` to the step that creates it)``.

:::tip
Since 0.3.0, set `LYNKEUS_SEED` to any value and each case draws the same random values on every run, and different ones from the case beside it. Use it when you compare the screenshots of two runs.
:::

For a value the backend must never have seen before, such as a sign-up email or a username, build it from one of these: `email: "qa-{{random.letters}}@example.com"`. With a seed those values repeat from run to run. A backend that keeps them then needs the case's `teardown` to delete what the case made, or runs without a seed.

## Run a case over several inputs

`matrix` in the frontmatter runs the case once per combination of values.

```md
---
id: signup
matrix: { locale: [en, fr], login: [phone, email] }
---
steps:
  - app.see: { testId: "signup-{{matrix.login}}-input" }
```

This runs four times. Each run is named after its combination, for example `signup[locale=fr,login=phone]`, and `{{matrix.locale}}` anywhere in the file is that run's value.

## Steps for one host only: `on:`

Sometimes one host needs a step the others do not, such as closing a native screen that the headless host never shows. Put those steps under `on:`. Everywhere else they are skipped.

```yaml
steps:
  - app.press: "#open-camera"
  - on: device
    do:
      - app.press: "364,84"
  - app.see: "#photo-preview"
```

| Value | The step runs when |
|---|---|
| `device` | The app runs on a simulator or an emulator |
| `headless` | The app runs on a host without a device |
| `ios`, `android` | The app reports that platform |
| `has:<command>` | The app registered that command |

Put `!` in front to turn any of them around: `on: "!ios"`.

## Steps of your own: macros

Every suite repeats a few sequences, logging in above all. A **macro** names a step and the steps it stands for. Macros live in `lynkeus.config.json`, under `cases.macros`.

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

A case then uses it like any step:

```yaml
setup:
  - create_user: { as: u }
  - app.login: { as: u, wait: Home.Main }
```

Inside a macro, `{{param.x}}` is what the case passed. A parameter that names an alias is that alias, which is why `{{param.as.user_id}}` reads the user's id.

`when` runs a step only if the case passed that parameter (`"when": "wait"`) or passed that value (`"when": "method=phone"`). `unless` is the opposite.

You do not have to spot the repetition yourself. When three or more case files open with the same app steps, `lynkeus case coverage` ends with a hint that lists them and prints the entry to paste under `cases.macros`:

```text
hint: 3 cases (profile-edit, settings-theme, search-empty) open with the same 4 steps; declare them once under cases.macros in lynkeus.config.json and call `- app.signIn: { u: u }` instead (each case passes the alias it makes, u, which the steps read):
  "app.signIn": [{"app.type":{"target":"#email","text":"{{param.u.email}}"}}, …]
```

The name comes from what the steps do: the last press that signs in, signs up or creates something (`#sign-in` gives `app.signIn`), else the screen they stop on (`app.goToHomeMain`). An alias each case makes in its own setup becomes a parameter of the same name, so the macro does not depend on a name it never sees. Lynkeus does not change the cases. Rename the macro and replace the steps where it makes sense.

## Things that get in the way: interruptions

An app may put something in front of any step: a lock screen, a consent sheet. Writing a step for it in every case does not scale. An **interruption** says what it looks like and how to get past it.

```json title="lynkeus.config.json"
{
  "cases": {
    "interruptions": [
      { "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }
    ]
  }
}
```

Before a press, a type, a swipe or a see, the runner looks for `#unlock-keypad`. If it is on screen, it runs the `do` steps first (`app.unlock` here would be a macro of yours). A step whose own text matches `unless` is about the interruption itself and is left alone. Only what a person would see counts: the step's targets, texts and testIDs. The routes it waits for or goes to do not, so `unless: "pin"` leaves a press on `#pin-key-1` alone but still clears a lock screen during `app.wait: Profile.ChangePin`.

## Run cases

```bash
npx lynkeus case run cases/settings-dark-mode.md   # one case
npx lynkeus case run                               # every .md under cases.dir
npx lynkeus case run --dry-run                     # parse and list the steps, run nothing
npx lynkeus case run cases/gift.md --host          # start the headless host for the run and stop it after
```

Each step prints as it finishes, then the case's verdict, then the summary:

```text
▶ settings-dark-mode — Settings: switching to dark mode
  ✅ app.call command: reset  (212ms)
  ✅ app.press #settings-button  (96ms)
  ✅ app.wait Settings.Main  (140ms)
  ✅ app.press Dark  (88ms)
  ✅ app.see testId: theme-dark-selected  (31ms)
✅ PASSED  ✅ 5  — 0.6s
✅ settings-dark-mode
1/1 passed
```

The command exits with 0 when no case failed and 1 otherwise.

When a step fails, the case prints which step it was and its error, the screen at the failure, the requests that failed or were mocked, and why the step failed. The screen is cut to what you would name in a check: rows of a list are counted instead of repeated, and testIDs and controls come before texts. `--verbose` prints the whole screen and every request. The run's `cases.jsonl` and `--json` always keep everything. Add `--continue` to keep running the remaining steps of a case after one fails, to see everything that is wrong in one pass.

To see a screen halfway through a case while you write it, put `app.dump` at that step. The run prints that screen in full under the case, with the requests the app made since, and the case goes on and can pass. Nothing has to fail to show it, and the step never scrolls, so it cannot close the sheet you wanted to see. `app.dump: { points: true }` adds each element's center, which a drag with `from` and `to` needs. Take it out once the case is done: it checks nothing.

`case run` reads every case before it bundles the app or starts a host. A step it cannot run, a key a step does not read or an alias no step creates stops the run in under a second, with every such problem listed at once.

### Retries

A failed case runs once more before it counts as failed. One that passes the second time is reported as `⚠ passed on retry`. `--once` turns the second chance off. See [Flaky tests](/guides/flaky-tests/) for what to do with those.

### Unsupported is not failed

A step the host cannot do, such as `app.network` or `app.clock` on a simulator or an emulator, is `unsupported`. The case stops there and is reported as one that cannot run on this host. It does not fail the run:

```text
3/5 passed, 2 cannot run on this host
```

### Where a case must pass

Your project decides where its cases must pass, and says it once in `lynkeus.config.json`:

```json
{ "cases": { "targets": ["headless", "ios"] } }
```

The targets are `headless`, `fastsim:ios`, `fastsim:android`, `ios` (your app on the iOS Simulator or an iPhone) and `android` (your app on the Android emulator or a phone). A team with Lynkeus FastSim for both platforms might declare `["fastsim:ios", "fastsim:android"]` and nothing else. If one case needs a feature only a device has, give it its own list in its frontmatter, `targets: [ios, android]`, and it replaces the project's for that case.

A run on a named target (`--on headless`, or `--host`) honors it too: a case whose `targets:` leave that target out is skipped with one line (`skipped on headless: login, its targets are ios, android`), not failed.

A case is finished when it passes on its targets. Check them all in one run:

```bash
npx lynkeus case run cases/settings-dark-mode.md --on targets
```

```text
✅ headless  settings-dark-mode
✅ ios       settings-dark-mode
headless 1/1 passed · ios 1/1 passed
```

Nothing else runs, so you do not pay for targets your project does not use. If a declared target is missing on this machine (no Simulator booted, FastSim not installed), the run names it with the reason and ends with `⚠ check incomplete`, and it fails: the case was not checked everywhere it must pass. If the project has no `cases.targets` yet, `--on targets` asks for them. `npx lynkeus status` proposes a value from what your machine has (FastSim for each platform of the app when it is installed, otherwise `headless` plus the platforms the app builds for), and `npx lynkeus init` writes that proposal when the config has none. Check it and change it if it is not what you want.

While you write a case, plain `case run` on the attached app stays the quick loop.

### Every target at once

To try a case everywhere this machine can run it, use `--on all`:

```bash
npx lynkeus case run cases/settings-dark-mode.md --on all
```

```text
✅ ios        settings-dark-mode
✅ android    settings-dark-mode
✅ headless   settings-dark-mode
○ fastsim:ios not available: not installed: `lynkeus fastsim install --platform ios`
○ fastsim:android not available: not installed: `lynkeus fastsim install --platform android`
ios 1/1 passed · android 1/1 passed · headless 1/1 passed · fastsim:ios not available · fastsim:android not available
```

`--on` also takes target names separated by commas: `ios`, `android`, `fastsim:ios`, `fastsim:android` and `headless`; `all` means those five. `fastsim` alone is FastSim on the bundle you made last, whatever its platform. `ios` is your app on the iOS Simulator and `android` your app on the Android emulator (or a phone on USB). With a Simulator and an emulator both running, both apps attach to the same Lynkeus port and each is driven on its own connection, so you do not need to rebuild either app or give it another port. The two device targets take turns, though: `ios` runs its cases, then `android` runs its own. Both apps dial that one port, and when one relaunched while the other ran, it could come back on the wrong connection and the cases landed on the other device's flow. The run says so in one line when it starts. Host targets (`headless`, FastSim) each have ports of their own and run beside the device targets. `simulator` is still there: it means whichever device app is attached, and with two apps open that is the one that connected last. `screen`, `press` and the other interactive commands drive one app at a time, the one attached on the port; the first answer after the other app dials in names the app it came from and says the other waits its turn, which is expected and not an error, and that `--on` reaches it. The host targets run side by side with each other and with the devices, so checking several costs about as long as the slowest one plus the second device target, if you named both.

With `all` or a list of names, a target the machine does not have is listed with the reason and does not fail the run: no Simulator or emulator of that platform is running, or its app did not attach within 3 seconds, headless is not set up yet (`npx lynkeus headless init`), or FastSim is not installed, has no bundle, or is not enabled for your organization. Each FastSim target uses the bundle of its platform you made last under `.lynkeus`, or the one `--bundle` names. A case that fails on any target that ran fails the run, and its line names the step and the error. `--verbose` adds the screen and the requests, as a run on one target would.

`all` never boots a Simulator or emulator, launches one, or installs the app: it uses the devices already running with the app open, and a device that is off is listed as not available. A run on a machine whose devices you must not touch can name `all` safely; to keep away from a running device too, name only the host targets (`--on headless,fastsim:ios,fastsim:android`). The one thing it may do on a running device is open the app again when it is running but not attached (stuck after a reload), as any attach does; `--launch` is not implied.

### Several cases at once: jobs

`--jobs <n>` runs n cases at the same time, each on its own host. Each job needs its own driver port: Lynkeus picks free ones and prints them, or you name them with `--ports`.

```bash
npx lynkeus case run --jobs 3 --ports 8123,8124,8125
```

The app or host of each job must dial its own port. With several jobs the longest cases start first, so the jobs finish together; `--in-order` keeps the order you gave. `--host-command` starts a fresh host for every case and stops it afterward. In the command, `{port}` is replaced by the port the host must dial and `{job}` by the job's number.

The jobs share one backend. A case that changes what every case sees, such as a global feature flag or a setting for all users, would break the cases running beside it: a sign-in that should have been refused is let in while another case has the flag on. Give such a case `exclusive: true` in its frontmatter:

```md
---
id: signup-closed
title: "Sign-up is refused while registrations are closed"
exclusive: true
---
```

It waits for the cases in flight to end, no other case starts until it has ended, and its setup is never made ahead. A case waiting to run alone goes before the cases asked for after it. With `--on`, the targets share that turn: while the case runs on FastSim iOS, no case runs on FastSim Android either.

More jobs are not always faster, because every job's app talks to the same backend. A local development server, one process that reloads code as it changes, often keeps up with about two apps at once. Past that, its requests take many seconds or answer 503 or 429, sign-ins time out and presses wait for data, so the run takes longer and fails more. Time the suite with `--jobs 1` and `--jobs 2` before going higher, and count each target of an `--on` run as that many more apps. A backend started the way it runs in production (code loaded once, several workers) takes more.

The machine has a limit of its own. Each FastSim or headless host keeps about one core busy, so once the hosts at once outnumber the cores (each host target in `--on` starts as many as its jobs, and no more than the cases it takes: a target with 2 cases starts 2), more jobs only make each case slower and send more of them to a second attempt. `case run` warns when a run starts more hosts than the machine has cores, and says the most jobs that fit, counting what each target really starts: on 10 cores, two targets of 95 cases and one of 2 fit jobs 4 (10 hosts), which ran in 160 s, where jobs 3 took 181 s. Two targets at once can also take longer than the same two one after the other.

Filming cuts that limit further: a filmed host also encodes its film, and takes about four cores. On a 10-core machine, 138 cases filmed with `evidence` failed 13 at jobs 8, sent 7 to a second attempt at jobs 4, and passed all at jobs 2, where the same suite passed at jobs 10 unfilmed. `evidence` and `case run --video` warn past one filmed host per four cores, and `evidence` says it in its own answer.

### Watch a long run

A run of many cases says where it is. In a terminal a status line stays under the output: cases done and failed, the time spent and left, and what each job is running and in which numbered section. From another terminal, or after the run, `npx lynkeus case status` says the same; `--progress json` prints the events on stdout and `--progress none` turns the line off. See [Progress](/reference/cli/#progress).

### Run only the cases a change reaches

```bash
npx lynkeus case coverage                          # which screens the cases touch, which none does
npx lynkeus case run $(npx lynkeus case impact --files)    # only the cases the branch's changes reach
```

`case coverage` crosses the route graph with the cases: a screen counts when a case goes to it, waits for it or checks it (in its own steps or in a macro it calls, with the parameters it passes), or went through it on its last passing run. A screen named only inside a macro's conditional block (`when`, `unless` or `on`), such as a sign-in macro's branch that signs the previous user out, counts only for a case whose last passing run went through it: a branch that did not run touched nothing. Its headline figure is the screens a case walks to, after a press, a swipe, typing, back, the app starting or a sign-in macro. A screen that cases reach only as the target of `app.nav` is counted apart as jumped to: opening it directly shows that it renders, not that a person can reach it. So write coverage cases as flows a person takes from a screen cases already reach. `lynkeus map plan --to <Route>` gives the presses, and when coverage is low, `case coverage` prints them for each screen that is jumped to or uncovered. An `app.nav` to the screen where a flow begins is fine. The figure counts only screens a person can reach: one that nothing in the app opens (a dead route), one registered only in a development build, or one reached only from React Native's dev menu is left out and listed with the evidence, and [`cases.coverage`](/reference/configuration/#casescoverage) lets you count one back or leave another out with a reason. For a screen that sits behind a backend state, the output names the request from the last runs (smoke, or a case's steps) that answered an error or came back empty, on the screen or on one that leads to it, and the fixture commands whose descriptions match, so you know which state to build. Under the figure, one line says why it can differ from a count of your own: only screens walked to count, out of the screens a person can reach, in this branch's route graph. A fresh CI checkout has no `.lynkeus/seen`, so there the steps and macros decide alone. A route bound to a navigator (a tab or stack navigator nested under a route) is not a screen to test: coverage leaves it out of its counts and `case impact` never lists it as untouched, while the screens inside it count as usual. `case run` keeps those screens in `.lynkeus/seen`, with the screen after each step, which is also where `case new` finds the way an existing case takes. `case impact` takes the screens a diff reaches and says which cases cover them, and which reached screens no case covers. A change to the file that registers the app, or to the root component it registers, reaches every screen, so every case is listed and the output says which file did it.

A change to a string table, such as the app's translations, does not reach every screen that imports it. Lynkeus recognizes the file by its shape (top-level object literals of strings, nested or not), compares its strings with the base, and keeps the files that name a changed key (`tx="settings:title"`, `t('settings.title')`, `strings.settings.title`) and the cases whose steps mention the old or the new text. The screens those cases check the text on count among the screens the change reaches: the route the case is on at that step, or the routes it covers when no step before names one. If a changed key is not written out whole anywhere, for example because a hook is bound to a prefix, the change reaches every importer as before and the output names that key.

A JSON file of strings counts as a string table too (`assets/i18n/en.json`), whether or not any file imports it, since apps often load translations by key at runtime. Its changed texts reach the cases that name them, and any file that names a changed key counts. A message in ICU form is matched by each of its plural and select arms: `{count} {count, plural, one {reply} other {replies}}` is named by a step that checks `1 reply`.

A change that only renames or removes testIDs is narrowed the same way. When the only differences in a file are the values of `testID`, `nativeID`, `accessibilityLabel` or `aria-label`, or of a navigator option that ends in `TestID` or `AccessibilityLabel` (React Navigation's `tabBarButtonTestID`), or comments and formatting, the file reaches no screen through its imports. Instead it reaches the cases whose steps name a changed testID, old or new, directly or through a macro, and the cases that name a changed label's text. Any other change in the file keeps every screen that imports it, and the other changed files in the diff still reach their screens.

## How it works

The runner opens one connection to the app and keeps it for the whole case. `app.` steps go through the same code as the terminal commands. Any step name that is not `app.`, `assert`, `exec` or a macro is sent to your fixtures command.

The runner also absorbs what only a device does. After a swipe on a device it waits for the screen to stop moving, since a pager keeps going after the finger lifts. After a wait for a route it lets the screen finish sliding in before the next press.

## Common problems

**`cases/x.md: no frontmatter (a case starts with --- and its id)`.** The file must begin with a `---` line, the frontmatter, and a closing `---`.

**`… must be one step, as verb: value`.** A list item has two keys. Each step is exactly one key; put parameters inside braces.

**`app.foo is not a step: Lynkeus has no command foo, and the project declares no macro for it`.** The verb is misspelled, or the macro is missing from `cases.macros`. `--dry-run` finds these without running anything.

**`port 8123 is held by another lynkeus case run`.** Two runs on one port would take turns at the app. Stop the other run or give this one other `--ports`.

**A swipe passes and the case fails on the next step: `app.swipe … changed nothing`.** The screen read exactly as before the swipe, so the finger landed on something that does not take that gesture: a slider whose knob sits elsewhere, or a pager already on its last page. Put `app.dump: { points: true }` before it, read where the knob is, and drag it with `from` and `to`.

**`app.wait: Next` times out on a screen where the Next button is plainly there.** A capitalized word is a route to `app.wait`. Quote the text, `app.wait: '"Next"'`, or use the element's `testId`.

**A request assertion passes for the wrong request.** A `request` counts only what the app asked for after the step before it began. To look further back, put `app.requests: mark` where the counting should start.

**A case that switches users ends up with the first user's data on screen.** Signing in as someone else through a dev-login link, or a second sign-in inside one case, can leave the first user's state in the app: cached screens, stored settings, a flow left halfway. Start the case with `app.relaunch` (storage stays) or the app's own reset command (`app.call: { command: reset }`) before the link, and check the new user's name on screen before going on.

**The cases live in another repository.** Set `LYNKEUS_CONFIG` to a second configuration file. It is read over the app's, and the paths under its `cases` are relative to it.

## Next steps

- [Fixtures](/guides/fixtures/): prepare and read the backend from a case.
- [Reports](/guides/reports/): keep each run as a report.
- [Case format reference](/reference/case-format/): every step and parameter.
- [Configuration reference](/reference/configuration/): every key under `cases`.
