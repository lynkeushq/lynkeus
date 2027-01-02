# Changelog

## Unreleased

### Added

- `steps` (`steps` over MCP): runs a YAML list of steps on the attached app the way a case would, without a case: fixtures commands, macros and app steps. The app stays as they leave it, and a name given with `as` lasts for the session. With `fastsim start --window` it is how an agent puts the app in a state a person asked to see, such as signed in as a user with a balance.
- `fastsim start --window` shows the app in a window, on a Mac.
- `backend` in `lynkeus.config.json` (`up`, `down`, `ready`, `timeoutMs`): how the project's backend starts on this machine. `case run` and `fastsim start` start it when `ready` does not answer and leave it up (`--no-backend` skips it). `lynkeus ci` reads the same keys; `ci.backend` still replaces them for CI alone.
- `case run --leave-open` leaves the app of one case open where it ends, in a window on a Mac, and `case close` closes it. `--shot` keeps a picture of the screen each case ends on. `--pace` waits after each step of the app so a person can follow it; without it nothing waits.
- `setup guide` says whether the project is prepared for whoever opens it next, and that the app, backend, data and sign-in steps are a one-time job for someone who can run the backend. A local backend counts as done only with its start command in `backend`, and test data only when every fixtures command says what it makes.
- `lynkeus setup guide` (`setup_guide` over MCP): everything a case needs, one step at a time: the app, its backend, test data, sign-in, targets, a first case, reports and CI. Each step says what the project already shows, what to ask the person, the options with their cost and what proves it; the answers stay under `setup` in `lynkeus.config.json`. `status` and `setup` name the next step.
- `network.allow` in `lynkeus.config.json`: the hosts beyond this machine FastSim may reach, for a test backend that runs elsewhere. Everything else still fails as offline. It takes a FastSim that has the list; an older one is refused with how to update it.
- `app.swipe` takes `optional: true`: skipped when its `target` is not on screen within 3 s.
- `app.dump` takes `all: true`, which lists what is hidden too, and says which requests a FastSim host never sent.
- A run pushed with screenshots also sends `screens.json`: the visible texts, `testID`s and frames of each screen a passing case left, without what fields hold or what was moving. The hosted report says from it what changed on a screen since the case's earlier passes. A service that does not take it is not sent it.
- `fastsim grant --nonce <hex>`: asks lynkeus.io for a grant bound to one host start (32 hex characters, never cached); grants are now bound to the machine's install id, and `fastsim-run` asks for a new one before every host.
- FastSim hosts check in with lynkeus.io when they start and every few tens of seconds while they run, and stop with exit code `5` when the organization's license was revoked or expired, the key or seat is gone, or the host binary is not one Lynkeus released.

### Fixed

- The report no longer tells another open pull request's change as yours. A run now says which commits and merged pull requests its code has (their numbers and hashes, not their messages), so the hosted service compares it with its own branch and with code it already contains. In CI this needs the checkout's history (`fetch-depth: 0`, which `ci setup` writes).
- `app.gallery` with neither a file nor `cancel: true` is refused before the run, saying what it takes. It used to fail at that step, inside the app.
- `status` and the help of `evidence` say how many filmed hosts the machine takes at once, before a run is started with more.
- Over MCP, `case_run` takes `video-touches`, and `evidence` takes it both there and from the command line: an agent could film a case but not ask for its touches.
- `why` no longer puts a missing element down to a refusal (4xx) nobody mocked as if the screen depended on it: it says so only if the screen needs that answer. A request still waiting for a host a FastSim host does not reach is said to need a mock or `network.allow`, not a longer timeout.
- `why` with no target, after runs that overlapped on one server, says the failure may be another run's and names the others; a run started beside another no longer makes it forget that one's failures.
- `map show` keeps the testIDs of files a screen imports apart from its own, with the screen a run saw them on, and names the file of a control that leads on from there.
- `case impact` puts a changed text down to the screen the case's last passing run was on at that step, not to the last screen its steps name.
- `case run --left` (`left: true` over MCP) no longer takes the cases another agent's stopped run left: each stopped run is kept apart, the answer says which one it finishes, and with several (or one of another process still running) it lists them and runs nothing until the files are named.
- `case run` says when a case was named twice (by file, or by file and id): it runs once, and used to say nothing.
- One request the fixtures server never answers no longer holds a run. A step given up while it waited (an `assert` with a `timeoutMs`, a stopped run) left its request in flight, and the next cases on that connection waited behind it; it now lets go of the connection, and the failure names the fixtures command, not the app or its host. With several jobs, a request that others like it overtook fails in about 30 s rather than `cases.fixtures.timeoutMs`; and once the server answers nothing, the next steps ask it `lynkeus.describe` first and fail in seconds.
- A step waits at most 20 s for the backend's own events (`cases.serverEvents`), and a case that got no answer once stops asking and warns. A fixtures server that went away held one step for all of `cases.fixtures.timeoutMs`, minutes for something only the report shows.

## 0.7.7

### Breaking

- `app.see` and `app.wait` with `within: "#testId"` look only inside that element. `app.see: { text, within }` ignored `within`, and the other forms took the nearest match wherever it was, so a text elsewhere on screen passed the check. A press still takes the nearest match. `nth` with a text on its own now counts too.
- `app.press` on a control the app lists as disabled (`~disabled` in a screen dump) passed with nothing pressed when the target was a text or an index: only a `#testId` target waited for its control to be enabled, and even that one pressed it anyway once the wait ran out. Every target that names an element now waits up to the step's `timeoutMs` (3 s by default) for it to be enabled, and a control still disabled then fails the step (`"Continue" stayed disabled for 3.0 s: …`); an `optional` press is skipped with a warning. A read-only field (`editable={false}`), a label with `disabled` and a disabled control inside one that is on are pressed as before, since the touch reaches what holds them, and a point (`"x,y"`) is still pressed at once. A case that pressed a disabled button to show that nothing happens checks it with `app.see: { target, enabled: false }`.
- In `app.wait`, the value of a `text:` key is always a text, a capitalized word included: `app.wait: { text: Idioma }` waits for the text, not for a route called `Idioma` (it timed out while the word was on screen). A bare `app.wait: Next` is still a route; write `route:Next` or the bare word for one.
- `app.see` with `props` (or `sdk`) but no `event` fails, in a run and in `--dry-run`: `props` checks an analytics event's properties, so `app.see: { testId: pay, props: { disabled: true } }` passed whatever the button's state. Check a control's state with `enabled: false`, below.
- `app.mock` with `times: 0` (and `lynkeus mock --times 0`) is refused, in a run and in `--dry-run`: such a rule answered no request. Leave `times` out for a rule with no limit.
- A case that calls, through `app.call` or a macro, a command the app's source never registers with `qa.register` fails before its first step (`the app registers no command X (its source registers a, b, …)`), in a run and in `--dry-run`. It used to run until that step. Register the command or drop the step; a source that builds names at run time is not checked.
- `lynkeus relay` forwards every path and every request header except hop-by-hop ones by default; pass `--prefix <path>` to limit the paths and `--headers <list>` to limit the headers.
- `on: headless` now matches only the headless host, not FastSim. Write `on: host` for either host, or `on: fastsim`.
- `--on all` now means `ios`, `android`, `fastsim:ios`, `fastsim:android` and `headless`. `simulator`, `emulator` and `device` still mean whichever device app is attached.
- `app.see: { testId, text }` checks the whole text (case aside). Add `contains: true` to match part of it.
- `app.call` of a command the app never registered fails the case (it was `unsupported`). Register the command or drop the step.
- `lynkeus ci` fails when `cases.targets` names no target a CI job can run. Add `headless` or a FastSim target.
- A Simulator or emulator still running JavaScript older than the source after one relaunch fails the run before any case. Reload the app (`r` in Metro).
- `init` and `setup` only propose `cases.targets`. Write them with `init --targets proposed` or `--targets headless,ios`.
- An expired or refused sign-in with nobody at a terminal exits 2 (was 1). Run `lynkeus login` in a terminal.
- `case run --push` without a reports key runs the cases and keeps their exit code (it exited 2); a failed upload ends with `⚠ report not uploaded`.
- The pull request comment's download link points at the uploaded artifact. Regenerate the workflow with `ci setup --write --force`.
- A step-level `on: ios` or `on: android` holds only on a device (Simulator, emulator, phone), as in a case's `targets:`; it no longer holds on the headless host or FastSim when they lay out for that platform. Write `on: platform:ios` for the old meaning, or `fastsim:ios` / `headless:ios` for one host.
- `app.press` (and `press`) on a target still covered once its wait runs out fails, naming what covers it (`#logout is covered by #promo-sheet at 0,400 390×444`), instead of passing with nothing pressed. Add `covered: true` (`--covered`) to tap it anyway; `js: true` ignores covering.
- `case run --on ios,android` runs the two device targets one after the other (it says so); both apps dial one driver port, and run at once a relaunch could land on the other's connection. Host targets still run beside them.
- `smoke --json` and its `summary.json` are an object, `{ results, skipped, stopped? }`, not the array of results: `skipped` lists the routes not opened for want of params and why, `stopped` why the run ended early and the routes it did not try. A run that stopped early exits 1.
- `app.see` and `app.event` fail on a key they do not read, in a run and in `--dry-run` (`app.see has no disabled`). Such a step used to pass whatever the app showed. Remove the key; for a control's state use `app.wait: { target, enabled: true }`.
- `case run` refuses two case files with the same `id` before anything runs, and names both files. Give each case its own id.
- Lynkeus never touches an Android phone it was not asked to use: `status` and every attach run `adb reverse` only on the device named (`--device`, `LYNKEUS_DEVICE`, `device` in `lynkeus.config.json`), or on the emulators when none is named. They used to reverse every phone `adb devices` listed. To use a phone, name its serial; `status` says so on the phone's line.
- `case coverage` leads with the screens walked to (reached after a press, a swipe, typing, back, the app starting or a sign-in macro) instead of every screen touched. A screen cases reach only as the target of `app.nav` is counted apart as jumped to. `--json` adds `walked` and `jumped` beside `covered`, and the next-screens hint (now under 80 % walked) lists the presses that walk to each jumped or uncovered screen, as `map plan --to` gives them, or says no path is known yet and to crawl first.
- `case coverage` gives its figure out of the screens a person can reach (`N of M reachable screens walked`). Screens nothing opens are left out and listed with the evidence: dead (no navigation, deep link, tab or run opens them), dev-only (registered only under `__DEV__` or an environment check, or opened only from such a branch) or dev-menu (opened only from `DevSettings.addMenuItem`). `--json` keeps them under `unreachable` and adds `figure`. Count one back with `cases.coverage.include`; leave others out with `cases.coverage.exclude` and a reason.
- A step target written as an object (`target: { label: "Pay" }`, also `what`, in `app.press`, `app.see`, `app.wait`, `app.type` and `app.swipe`) with a key other than `text`, `testId`, `contains`, `nth` or `within` fails, in a run and in `--dry-run`, naming the string to write. It looked for the object's JSON on screen. One with those keys is read as them: `target: { text: "Pay" }` is `text: "Pay"` (in `app.type` and `app.swipe`, `target: '"Pay"'`).
- An `app.mock` route (and `lynkeus mock`) that ends in `$` without starting with `^` is refused when the case is read: only a leading `^` makes a route a regular expression, so the `$` was a literal part of the path and the rule matched nothing. The error names both routes it may mean.

### Added

- Protocol (optional field): `RunStep.route`, the screen the app was on when the step ended. A run that keeps frames writes it in `cases.jsonl`, so a report can show a case screen by screen.
- `case run --video --video-touches` keeps where each step tapped or swiped (`touch` in `cases.jsonl`, as parts of the window), for the report to mark it over the film. Off unless asked.
- A case can start its app in a language of its own with `launch: { locale: es-AR }` in its frontmatter, over the run's `--locale`: one suite can hold cases written for different languages.
- On FastSim and headless, a command that fails after the backend refused the app as too old (417, 426) says so first, with the native constants whose value the host guessed and the `nativeMocks` that set them. Only a failed case said it.
- A failed case says when its `patch` reached an answer the server gave with an error status: the patch changes the body, not the status.
- The guide on splitting an app among subagents says to split the areas with long flows, to settle shared data first and to raise `jobs` once an agent works alone.
- `app.wait: { request, status: 4xx }` (or `"4**"`) waits for any answer of that class. A diff against a branch that exists only on the remote (`--base main`) says to pass `--base origin/main`.
- A case's `app.mock` with `patch` or `remove` is in force before the app's first request when the run starts the host (headless, and Lynkeus FastSim from its next kit on), as its rules already were: after `app.relaunch`, the first answers could reach the app unpatched. A failure's short answer says when a mocked request went to the network as the app started.
- A case's `matrix` takes objects: `matrix: { case: [{ country: peru, button: "#a" }] }`, read as `{{matrix.case.country}}`.
- `app.dump: { verbose: true }` prints a listing of more than 120 elements whole. `app.see` with a route's name as a text says how a route is checked, and `app.wait` with `optional` says what to use instead.
- `app.call: { command: webview, params: { action: message, data } }` hands the app a message as its WebView's page would post it, and `{ action: navigate, url }` an address the page goes to, on FastSim and devices as on headless: what follows a payment or sign-in page no longer needs the page.
- `case run --left` (`left: true` over MCP) runs only the cases the last stopped run did not reach, on the targets it left them out of.
- Runs at the same time on one machine share its cores: a case on a host of its own waits for a place, one per core over all of them. Seven agents each running their own cases used to start some 30 hosts on 10 cores, and fixtures and waits timed out.
- A fixture the server refuses says what it was asked with, marking the params `cases.refs` added.
- Native values a host could not answer: only a constant that looks like a version is said to reach the backend, and a version constant a file imports is no longer taken for one of that file's own module.
- `case impact` no longer picks a case that checks another key's longer text which holds the changed one.
- `status` names the variables the app's source reads beside `__DEV__`, which a FastSim bundle needs in `build.env`.
- `why` names the request a backend answered 429 and what it said.
- A YAML error in a case gives the line of the file, and says when a text needs quotes.
- The map also follows `popTo`, `jumpTo`, `dismissTo` and the ways an app adds to its navigation object (`navigation.resetTo('Home')`): the screens they open were listed with no way in.
- `case run --brief` says why a passed case may have passed on the wrong thing, not only which.
- The note that a write's answer may have undone a mocked read also covers a route written as `^/path$`.
- Runs started side by side in one project each keep their own progress file: they emptied each other's. `case status` lists the others.
- A failure after a swipe that moved nothing says so on FastSim also in a run with frames, and on a screen that animates by itself.
- `app.wait: { gone: "#sheet" }` is refused before the run: it waited for nothing and passed.
- An interruption the case has just answered itself (a passcode it typed) is left alone while the case waits for the request that sends: its steps used to land on the next screen.
- `status` says, with FastSim installed, how many jobs this machine takes and that the bundle is a release one (`__DEV__` false), before a run rather than after it.
- `app.back` right after the app opened an in-app browser warns that it went back in the app: FastSim draws no browser.
- A press that moved a form to its next question is no longer said to have changed no screen.
- A request check that comes after its request says so first, and no longer blames a native HTTP client for a request that was seen.
- `case run --left` also runs what a run ended with Ctrl-C did not reach. It said nothing was left.
- `app.back` right after a sheet or modal starts to open waits until it stops moving before closing it. The tap that closes it was ignored while it slid in, and the screen under it went back with the sheet still up.
- `app.gallery` with a file that does not exist fails at that step on a headless or FastSim host, naming where it looked. The pick used to pass, and the app's upload failed several steps later.
- `case run`, `case check` and the other commands that take case files take a case's id too, and a file that is not there names the nearest cases.
- `patch: { list: { $add: [x] } }` in `app.mock` (and `lynkeus mock --patch`) adds items to the list the server answered, and `$remove` takes some out. A plain list still replaces it whole, which made a case copy a long one to add one item.
- `app.mock: { …, optional: true }`, for a rule a macro sets and not every case needs: one the app never asks for is no warning.
- `why --case` shows what the attempt before a case's last pass failed at.
- A run says when the machine slept during it, since the steps that failed around then failed from that.
- `within`, `above` and `below` take `{ testId }` or `{ text }`, as targets do. `matches` takes the inline flags other languages write (`(?i)paid`).
- Request lists say what a refused or failed request answered, and mark the ones a patch changed `(patched)`.
- `app.swipe` takes a target as `from` or `to`, besides a point. Its help now says that a swipe on a target starts at the target's edge, not its center, so a slider needs no coordinates.
- `evidence --fresh-hosts` (`fresh_hosts` over MCP), as `case run` has it.
- A failed case that mocks a read names a write under the same route that the server answered (`PATCH /user/language` with `GET /user` mocked): the app may have kept that answer over the mocked one.
- `map show` (`map_show`) also says what each control of a screen waits for (its `disabled`, the state it is rendered in) and every call that opens the screen, with the control it answers and its conditions, quoted from source with what the names in them are. The route map is built again once, on the first command that reads it.
- A failed case that mocks a route says when a WebSocket brought the app messages naming the same data (`active_campaigns`), which can undo the mocked answer, with the `app.mock: { socket, message, drop }` that keeps them out. It needs the lynkeus-agent of this version.
- `cases.nativeMocks` answers native methods in callback style: `result` calls the app's callback with `(null, result)`, and `callback: [...]` with exactly those arguments. A run names each callback that nothing answered (FastSim needs a kit with `callback-mocks`).
- A case can be marked as a known bug of the app: `knownBug: { reason, fails }` in its frontmatter, `fails` being the step, or part of the error, it fails with. It runs once; while it fails there, the run lists it apart (`🐞`, in the output, `report.html`, the CI summary and the pull request comment) and stays green; when it passes, the run fails and says to remove the mark. A failure anywhere else, the setup, the host and the fixtures command included, is an ordinary failure that says it is not the known bug, so the mark hides no new one; with a reason alone the failure counts too, and the run gives the line to write. `run.json` counts them in `totals.knownBugs`, `cases.jsonl` carries the reason, and a mark without a reason is refused before the run and by `--dry-run`.
- `lynkeus crawl --read-only` (`read_only` over MCP) answers every POST, PUT, PATCH and DELETE with a 403 before it leaves the app, so no press changes the user or the backend; `crawl.login` still signs in.
- A case whose frontmatter has `nativeMocks`, `nativeViews`, `nativeHttp`, `macros` or `interruptions` is refused, in a run and in `--dry-run`: those belong to `cases` in `lynkeus.config.json`, and in a case they did nothing without a word.
- `app.mock: { socket: "/cable", message: "balance", drop: true }` (`lynkeus mock --socket`) controls the messages a WebSocket brings the app, which used to undo a mocked answer: `drop` keeps them from it, `hold` until `release`, `patch` and `remove` change their JSON. It needs the lynkeus-agent of this version in the app.
- `app.see` checks order on screen: `app.see: { text: "Coffee today", above: "Rent last week" }`, or `below`, with a `#testId` or a text. Both elements have to be in view; a failure says where each one stands.
- `lynkeus headless doctor` (and the `headless_doctor` MCP tool) lists, before any run, the version-like constants the app's own native modules hold that FastSim and headless do not provide (`AppUpdater.BUNDLE_VERSION`), with a `nativeMocks` entry to paste and a placeholder value; it does not write the value. A backend that refuses an app whose version header reads `undefined` no longer shows up only after a failed run.
- A case can set its own clock in its frontmatter: `launch: { time: "12:00" }` starts the app's clock at that time of day on the date the case starts (UTC unless the time ends in an offset, `"09:30-03:00"`), and `launch: { epoch: "<instant>" }` at an instant. Every other case keeps the run's `launch.epoch`, so a case that depends on the time of day (a payout provider closed at night) no longer moves every case's clock away from the backend's. FastSim and headless hosts started per case get it at launch and at each relaunch; a headless host shared by cases (`--host`, `--keep-hosts`) moves its launch clock for that case only (`clock { launch }`, new in lynkeus-headless). A Simulator, emulator or phone keeps its own clock: the case runs on the device's time and warns that its clock was not applied, `brief` included. A `launch` the run cannot read, or one with another key (the seed, locale and time zone stay run-wide), stops the run before it starts.
- `app.wait` `anyOf` takes every target form a single wait or `app.see` takes: `{ testId, text }` (that testID saying that text), `contains`, `nth`, `within`, `enabled` and `value`. A list with such an entry is checked entry by entry with the same check `app.see` makes of one target, without scrolling, and its timeout says what each entry lacked; a list of plain `{ testId }` and `{ text }` entries is still the agent's own wait.

- A press that opens a system sheet on a host (React Native's `Share.share`, an iOS action sheet) warns that the host does not draw or answer it, and a step that fails within two steps of it names the sheet; one the app opens after an await in its handler is read from the screen when the step fails. A share library's native call (react-native-share's `RNShare.open`), which the agent cannot see, is named from what the host says the app called, as the likely cause. The agent notes these calls and reports them on the press and in the screen (`sheet`).
- The FastSim guide says what happens to realtime updates there: a WebSocket to this machine connects to its server as on a device, `app.mock` can hold, drop or change its messages but sends none, and a screen waiting for a push waits until the backend sends it; it lists the ways past (a fixture that changes the record, a mock of the HTTP request the screen makes after the event or polls as a fallback). The coverage blockers page says the same in a line.
- A run that had FastSim or the headless host ends with a line for each `on: ios`, `on: android` or `on: device` that held on no target of the run, naming how many steps it skipped and in which cases, and what to write instead (`platform:ios`, or `fastsim:ios`): such a block never ran on a host, and the case passed as if it had. `cases.jsonl` keeps each case's conditions as `onSkipped` and `onHeld`.
- `app.gallery` (and `lynkeus os gallery`) works on Lynkeus FastSim too, with a kit from 2026.12.16 on: react-native-image-picker's `launchImageLibrary` and `launchCamera` answer each pick with the file the case queued, or a cancel, as on the headless host. A path on this machine (`./fixtures/id.jpg`) reaches FastSim as its `file://` URI, so the app can show or upload it.
- A run on FastSim lists, under `restarts Lynkeus FastSim did not do`, the calls the app made to a method of its own module named like a restart (`restart`, `reload`, `relaunch`, `restartApp`) that FastSim answered with nothing, with the `nativeMocks` entry (`restart: true`) that makes FastSim start the app over.
- `case run --fresh-hosts` starts a headless host for every case, with `--host` and `--on headless` too, which keep one per job and reset it between cases. A case that fails on a kept host after another case ran there gets a note that names the flag: module-scope state outlives the reset. `--host-command` takes `{lynkeus}`, this same CLI, so `LYNKEUS_PORT={port} {lynkeus} headless start` works where the project does not install `lynkeus` (it ran under `npx -y lynkeus@…`); the headless guide no longer says `npx lynkeus headless start` there, which failed without a local install.
- `app.mock` takes `remove: [user, data.items.0]` and `lynkeus mock` `--remove <paths>`: the request reaches the server and those dotted paths are deleted from the JSON of its answer, with or without a `patch` (a `null` in a patch still sets null); an answer that is a list takes `remove` alone (`remove: ["0"]`). It needs an agent that knows it; an older one fails the step instead of passing with the fields still there.
- The coverage guide (website, and `guide coverage` data) says what bounds how much of an app an AI covers: a test-data tool that builds any backend state in seconds, as commands against a local backend or a test-only endpoint on development or staging, and what makes one good.
- `app.dump` prints the screen at that step in full (as a failure's `--verbose` screen) and the requests the app made since the dump before it, and the case goes on: the case's answer shows each dump under the case, passed or failed. It waits for a quiet moment and never scrolls. `app.dump: { points: true }` adds each element's center as `@x,y`, for a drag with `from` and `to`. A check for text no screen has was the way to see a screen mid-case: a failed run each time, and a scroll that could close the sheet it looked at. The first failed check of a session says `app.dump` exists.
- `case run` checks every case it was given before it bundles the app or starts a host, and refuses the run in under a second with every problem of every case listed (`✗ nothing run: N problem(s) found before starting any host`): a step Lynkeus does not have, a key a step does not read, an unknown `on:` condition, an alias (`{{v.name}}`, or `user: v` with `cases.refs`) that no step of the case creates with `as:`.
- `app.wait` takes `contains: true` as `app.see` does (`{ text: "CONFIRM", contains: true }`), with `gone`, `within`, `nth` and `timeoutMs`; it scrolls only with `scroll: true`.
- A parameter `cases.refs` names takes a part of an alias: `user: p.user` reads `user_id` from what `as: p` kept under `user`, as `{{p.user.user_id}}` does; a part that is the id itself is sent as it is.
- A swipe after which the screen reads exactly as before (no element moved, no text changed, and on FastSim no render) warns, on FastSim and on a device, and the warning shows under the case even when it passes. It used to pass in silence (a slider swiped six ways, frames identical).
- `app.see` reading a control's `text`, `enabled` or `value` by a testID several elements carry warns that it read the first, and a failure says so with `nth: 1` to read another.

- `assert` takes `contains`, the word `app.see` uses, as `includes`; an assert with no matcher names all of them.
- A request in `app.wait` and `app.see` takes `*` inside a query value (`?window=7d*`) and `**` in its query, which asks nothing more than the parameters named.
- The headless host answers `keychain`: `app.call: { command: keychain, params: { set: { <service>: <password> } } }` puts items in the app's keychain (react-native-keychain) before it reads them, then `app.relaunch` starts it with a session an SDK restores from there. `null` takes a service out; the reset between cases empties the keychain.
- `app.see: { target, enabled: false }` (or `true`) checks that a control is there and disabled (or enabled).
- `lynkeus why --run <run>` (`run` over MCP) explains a failure of an earlier run from its folder: a name under `.lynkeus/runs` or an `--out` folder; with `--case`, that case's failure there. It works after the MCP server restarted.
- `case_coverage` over MCP takes `json: true` and answers the whole result as JSON; a list the text cuts short says so.
- MCP tools take a case step's spelling of an argument: `timeoutMs` for `timeout`, and `target` or `testId` for a tool whose first argument is a target (`wait { target, timeoutMs }`).
- `app.press: { target, text }` presses that text inside the target, as `within` does. It was refused.
- `assert` reads `path: list.length` (a list's or a text's length), and `matches` reads a list or an object as its JSON.
- A request in `app.wait` and `app.see` written as one regular expression takes several methods: `^(PUT|POST|PATCH) .+/pin`.
- With Yarn, `init` and `headless init` let this CLI's own pre-release through `npmMinimalAgeGate` themselves: they add `lynkeus-agent` and `lynkeus-headless` to `npmPreapprovedPackages` in `.yarnrc.yml` (nothing else, keeping the file), install again and say so. They used to stop and name the setting.
- On FastSim, a request header that carries a native value the host does not know (`X-BundleVersion: undefined`, which a FastSim kit newer than 2026.12.06 logs) is listed after the run, under the failed case and in `why`, with the `nativeMocks` entry that sets it. A constant read as `undefined` is said to reach such requests; older kits' `readAs` values read as before.
- `cases.knownNoise` in `lynkeus.config.json`: words or `/regex/` that a reason `why` or a failure gives may hold (a third-party host the host has no network for, a native HTTP client the app depends on), and native values a run reads unanswered. Those reasons are left out and counted in one line, and those native values are not listed after the run.
- `contains: true` with a `testId` in `app.see` and `app.press` finds the element whose testID holds it (`{ testId: "-account-0", contains: true }`). A text that only a testID holds fails saying so.
- `lynkeus mock <route> --patch <json>` and `app.mock: { route, patch }` let the request reach the server and merge the object into the JSON body of its answer (objects key by key, anything else replaces), so a case changes one field of a real answer. The agent does it in the app on every target (`netpatch`, lynkeus-agent 0.7.7); a request it changed is marked `patched`, and a patch that changed nothing is a warning with the reason.
- `smoke --read-only` (`read_only`): requests other than GET, HEAD and OPTIONS are answered 403 by a mock rule before they leave the app, so the screens it opens write nothing. Without it the answer counts the writes the screens sent, and the tool description says a jump runs each screen's own requests.
- `app.see: { value }` checks what a text field holds: the target's field, or any field on screen (`contains: true` for a part). On the headless host a field reads its `value` prop, so an uncontrolled one may not show what was typed.
- `record` runs on Lynkeus FastSim when its kit traces touches (`touch-trace` among its capabilities); other FastSim kits are still refused with the same message.
- A run on FastSim or headless that stops on a `417` or `426` after launch names the values the app likely sends as its version (its own native constants, react-native-device-info, expo-application), which the host guessed, and the `nativeMocks` entry that sets them.
- The headless host takes back the app's jest unit-test mocks that hide a native module `nativeMocks` sets: a package mock in the root `__mocks__` folder, and a `moduleNameMapper` entry that sends the app's own wrapper of the module to a mock file (the host runs the wrapper). It says so as it starts, and `headless doctor` lists them; such a mock kept the version `nativeMocks` set from reaching headless, where an "update required" gate then stopped the app.
- `cases.coverage` in `lynkeus.config.json`: `include` counts routes back that Lynkeus found no way into (one the app opens from a push payload or a server answer), `exclude` leaves routes out of the coverage figure, each with its reason. An entry without a reason is still counted, and the output says so.
- `case coverage` names the backend state a screen no case reaches seems to need: the request of the last runs (smoke, or a case's steps) that answered an error or nothing to show (`[]`, `{}`, an object whose lists are all empty), on the screen or one that leads to it, with the fixture commands whose name, summary or `produces` share its words. `--json` has them under `needs`. `case new` puts the same note and the likely fixtures, with what each does, in the draft.
- The fixtures protocol's `lynkeus.describe` answer takes a `catalog` beside `commands`: one entry per command with `summary`, `params` (each a one-line description or a param object), `produces` (the backend states it leaves) and `example`. `commands` can stay a list of names. `fixtures describe` prints every field, and `--search <words>` keeps the commands that mention them.
- `smoke` keeps, for each request a screen made, whether its answer held nothing to show (it asks for the answers' bodies, and keeps only that).
- `app.notification` (and `lynkeus os notification`): a push notification the person taps, for the screens an app opens only from one. The app gets what the tap hands it, in the shape React Native Firebase messaging, expo-notifications, notifee and PushNotificationIOS build natively: without `cold` the app is running and each library's open event fires (every target; it fails when no library listens yet), with `cold: true` the app starts again and each library's initial-notification call answers it once (headless and Lynkeus FastSim; unsupported on a Simulator, emulator or phone). `url` is a link the notification carries, opened as the OS hands one, or the launch URL with `cold`.
- `build.android.reverse` in `lynkeus.config.json` lists ports on this machine the Android app reaches at its own `localhost` (a dev backend on 3000). `setup` and every attach run `adb reverse` for them, and for the port of a `localhost` `apiUrl` or `ci.backend.ready`. A request wait that fails on Android after the app sent to an unforwarded `localhost` port names the port and the key.
- `case coverage` under 80 % ends with what to cover next: the untouched screens grouped under the covered screen the fewest presses away (from the route graph and crawl's edges), with the macro that lands there, then the screens no known way reaches, and that `smoke` opens every screen in one run. `--json` has it under `next`. The MCP instructions tell an agent asked to cover an app to repeat `case_coverage` and write cases until only screens needing data it cannot produce remain, and when to use `smoke` and `record`.
- `app.press` takes `contains: true`, as `app.see` does: it presses the first element whose text contains the target text (`"60"` for a chip that reads `+$60`), waiting up to `timeoutMs` for it.
- `"logbox": "dismiss"` in `lynkeus.config.json` keeps React Native's LogBox closed in a development build whenever Lynkeus drives the app (`case run`, `smoke`, `crawl`, `screen`, `press`), asked again each time the app connects so a relaunch keeps it; each error it would have shown goes into the case's warnings, the crawl press's problems or the smoke route's problems. The agent reports LogBox in `screen` (`logbox`) and answers a `logbox` command.
- `lynkeus cloud` (`cloud` MCP tool) lists the reports service's tools or calls one with `--args <json>`, including pass-rate, timing, flaky-case and event trends.
- `lynkeus setup [--platform] [--rebuild] [--targets]` connects an app in one call: init, device, Metro, CocoaPods, dev build, launch and `status`. New `avd` config key.
- `cases.targets` declares where cases must pass (a case's `targets:` frontmatter overrides it); `case run --on targets` runs each case there and nowhere else.
- `case run --on` takes `ios`, `android`, `fastsim:ios`, `fastsim:android`, `headless` or a list, runs them side by side (the two device targets in turn), and answers one line per case per target; `--brief` lists only failures.
- `lynkeus evidence` runs cases with a frame per step, a film and `report.html`, flags frames that look wrong, and writes a `contact.jpg` sheet per case.
- Every `case run --out` writes an offline `report.html` (`lynkeus report html <dir>`, `report_html`; `--embed` inlines frames, `--embed-film` the film), and `--video` now films Simulators, emulators and phones.
- `lynkeus ci setup` (`ci_setup`) plans and, with `--write`, writes a CI workflow; `map ci --cases` adds a `ci --affected` job; `ci --affected --on-diff-error fail|all` handles a diff git cannot make.
- The CI pull request comment leads with what broke and why, groups failures by cause, and shows a GIF of a filmed failure; `ci setup --base-frames`, `ci --keep-base-frames` and `case run --keep-frames`/`--base-frames` compare with the base branch.
- `lynkeus reports setup` (`reports` tool) writes `report.project`, `report.push.caseRun|evidence|ci` and a git-ignored `.lynkeus/reports.env`; runs then push on their own (`--no-push` skips); `report list --project`.
- Event changes: a passing case is compared with its last pass by events sent and errors met (`eventChanges` in `run.json`, the report, the CI comment); `app.event` asserts SDK calls, narrowed by `sdk:`.
- `cases.nativeHttp` names native HTTP client modules so request checks, `why` and reports see their requests, with the response shape `app.mock` answers in.
- `smoke`, `crawl` and `record start`/`record stop` are served over MCP; `record stop` drafts a full case, and the `crawl.login` config key names a macro that gets a crawl past a sign-in.
- The Lynkeus skill ships in the package with two subagents (`lynkeus-setup`, `lynkeus-runner`): `init` or `lynkeus skill install` installs them (`--no-skill`, `LYNKEUS_NO_SKILL=1`); `lynkeus guide [topic] [section]` and `guide capabilities` read it.
- New MCP tools `swipe` and `os_appstate`; `case_run` takes `frames`, `settle`, `still` and `budget`; `why --on` (`on`) picks a lane, FastSim and headless included.
- Long runs: MCP calls send progress at least every 20 s, `--budget <s>` stops a run and names the cases left, `cases.stepCeilingMs` fails a hung step, and each step records its `phases`.
- On FastSim: `app.see: { browser: "<url>" }` checks an in-app browser, `cases.nativeViews` maps a custom native view to a built-in one, and `cases.nativeMocks` answers calls with `{ "result": r, "sync": true }` or `ASWebAuthenticationSession.callbackURL`.
- `press` answers an OS prompt over the app on the iOS Simulator through [AXe](https://github.com/cameroncooke/AXe) when `axe` is on PATH; `os permissions grant notifications` works on Android.
- `app.see: { scroll: false }` checks only the visible window; `app.see: { request }` takes `answered: false` and `status: 0`; `cases.interruptions` `see` takes `{ testId }` or `{ text, contains }`.
- The route map reads Expo Router routes from their files, learns edges from ordinary presses (`.lynkeus/edges.jsonl`), and rebuilds itself when a source changes.
- `case run` keeps passing cases' screens in `.lynkeus/seen` without `--seen`; `case new` reuses the way an existing case takes and the project's macros; `case coverage` suggests a macro for repeated opening steps.
- `headless doctor` flags Nitro packages; `--fix` writes a `react-native-nitro-modules` mock and `--explain` gives the cause and fix.
- `status` lists every app on the driver port and the process holding a taken port; an app with another project's token gets a `wrong-token` error.
- `os` commands take `--device`; `os language` takes `--app`, works on Android, and on iOS survives every relaunch (`LYNKEUS_LAUNCH_ARGS_DIR` moves the store).
- The agent sends the app id in its hello, so relaunches no longer need `app` or `--app`; `lynkeus-agent` exports `enabledByDefault`.
- Protocol (optional fields): `HelloEvent.appId`, `js: { loadedMs, refreshedMs }` in hello and ping, `Response.method`, `RunStep.phases`, `RunCase.warnings`, `NavigationAdapter.declares`.
- `build` in `lynkeus.config.json` tells `setup` the iOS `scheme` and `configuration`, the Android `variant` (`devDebug`), the `appId` that build installs, the project's own `command` (run with `LYNKEUS_DEVICE_ID`), and the `env` the build and Metro get.
- `headless doctor --fix` adds `lynkeus-[^/]+/` to the allow-list of the jest config's `transformIgnorePatterns`.
- On headless, `cases.nativeMocks` answers `getConstants()` with the constants it sets, takes `"Module.getConstants"` as the call, and returns a `{ "result": r, "sync": true }` answer directly, from the host's start.
- `crawl` presses a plain button again when its press changed the screen only in place (an eye button that hides a balance), to put the setting back, and lists such presses in its summary.
- `setup` names the files in the repository its prepare steps and build changed (`pod install` rewrites `ios/Podfile.lock`), so you can keep or revert them.
- Protocol (optional fields): a `touch` trace entry's `moved`, a `swipe` command entry's `target` and `direction`, and `trace`'s `now`.
- `LYNKEUS_LOCK_DIR` moves the files a `case run` claims its driver ports with, and `LYNKEUS_PICK_PORTS_FROM` sets the lowest port a run picks for itself. Together they keep a set of runs (the CLI's own unit tests, a sandbox) apart from the real runs on the machine.
- A fixture request lists in `implied` the params Lynkeus added that its step did not name (the latest user, by `cases.refs`), and `user: false` on a step sends no user, for a fixture keyed by something else.
- `cases.stillIgnore` in `lynkeus.config.json` lists elements that move on their own (`#testId` or text). On a FastSim host, a step whose screen moves only there counts as still, and is no longer reported as a frame of a moving screen.
- `why` ranks an error the app reported (a thrown `console.error`, an error event sent to a crash or analytics SDK) above failed requests. When every failed request is a 4xx, they are listed after it as refusals, not as the cause.
- A failed case says when it changed since it last passed on that lane: the date of that pass, the old and new version, and each step edited, added or removed. When the steps read the same, a macro the case calls changed.
- A notice that repeats unchanged across runs (a native HTTP client, an event a case stopped sending) is said in full once and in one line after; `--verbose` repeats it. Kept in `.lynkeus/notices.json`.
- `smoke` opens a screen no navigation reaches (a tab of a tab bar that is not open) the way runs reached it: on the screen a recorded press led there from, that press.
- `fastsim start` (`fastsim_start`) launches the app with the config's `launch` locale, time zone, seed and epoch, as case runs do, and says which it applied, or that this FastSim cannot set the language.
- `cases.nativeMocks` takes `{ "restart": true }` for an app's own restart module (`"AppRestart.restart": { "restart": true }`): on FastSim the call restarts the app's JavaScript in the same host and keeps its storage, as a device does. FastSim already restarts on React Native's `DevSettings.reload`, `react-native-restart` and `expo-updates`' `reloadAsync` without a mock. `restart` is a boolean on a `Module.method` key, and an entry with it takes no constant keys or `screen`.
- `why --case <id>` (`case` over MCP) explains the last failure of that case, from any run the process kept. On an MCP server several agents share, `why` with nothing given explains the last run, which may be another agent's.
- `{{random.letters.<name>}}` and `{{random.digits.<name>}}` give one value for the whole case under that name: type it, then check for it. A bare `{{random.letters}}` is still new at each use.
- `app.wait: { request }` and `app.see: { request }` take `*` in a path for one segment or part of one and `**` for any number of segments (`GET /api/v3/*/status`); a path that starts with `^` is a regular expression, as in `app.mock`.
- `report list` shows the runs of `report.project` unless given `--all` (or `--project`); `--events` lists each run's event changes, which are otherwise one count. `report push` takes the folder a `case run --on` wrote and pushes each target's run in it.
- `evidence --jobs <n>` (`jobs`), with `--on` or `--host`, runs cases side by side as `case run --jobs` does. Evidence still runs one case at a time by default; filming loads the host, so a tight wait that passes in `case run` can fail under evidence.
- `assert` takes `timeoutMs`: it reads the backend again, every half second, until the value holds, for a change the backend books a moment after the app shows it (a credit a background job writes). A failure says how often it read (`balance is 100 (read 11 times in 5000 ms)`). Without it the assert reads once, as before.
- Inside a macro, a parameter that names a part of an alias is that part: `as: p.user` passes the user a fixture answered one level down (`{ user: { user_id } }`), with no extra step to bind it again.
- Each step's `phases` add up to its `ms`: what the runner's own reads take between the timed phases is `other` (in `cases.jsonl`, the console and the report).
- A step on FastSim that fails at a testID that never appeared names a `__DEV__` check in the app's source when there is one: in the file that draws the testID, or in a file that uses it (directly or through a function of its own that checks `__DEV__`). FastSim runs a release bundle and headless runs with `__DEV__` true, so a sheet shown only in a development build (a test sign-in) passes on one and is never drawn on the other. Keep such a case to headless, or show the sheet from a setting.
- When that `__DEV__` check also accepts a build-time value (`__DEV__ || process.env.TEST_BUILD === '1'`), the failure's reasons say so and give the `build.env` entry for `lynkeus.config.json` that makes the FastSim bundle carry it, instead of suggesting headless.

### Changed

- `app.wait: { request, status: any }` waits for whatever the request answers. A `status` that is neither a number nor `any` is refused; it was read as "a 2xx".
- A failed check whose text is on screen in other words no longer lists refused requests (4xx) beside it as a possible cause.
- With `brief`, a case that passes in spite of its `knownBug` is named. It failed the run without a line that said so.
- `lynkeus map show` (`map_show`) takes several screens at once, lists their testIDs in a line each (seen in the app, then from source) and each screen they lead to once. The MCP instructions and the coverage guide point at it before the app's source.
- The coverage guide says what a long session costs, the number of turns, and to send independent calls in one; how to split an app among subagents is a section of its own (`coverage split`), which no longer recommends starting each from an empty context.
- A case whose own `targets:` name a target the project's `cases.targets` does not, and this machine lacks, is said as not checked and no longer makes `--on targets` fail as incomplete. A target the project declares still does.
- With `brief`, a long note is no longer cut at a colon among its first words (`on: ios held on no target…` read `on …`), and that warning is marked `⚠`.
- `lynkeus ci --affected` names the changed files it does not count because only Lynkeus’s own setup changed them, as `case impact` does.
- An element that moves by itself (a ticking balance) and was moving in five frames of a run or more is said once by `evidence` and `case run`, with the frames, the cases and the `cases.stillIgnore` entry to add, instead of once a frame among `frames that look wrong`. A frame where something else moved too is still listed; `answer.txt` and `--verbose` keep every one.
- Every `app.dump` listing is kept in a file (`dumps/` under `--out`, else `.lynkeus/dumps/`), in every run, and the answer names it beside the listing and once at the end; it was kept only with `--on` and `brief`, and lost when a client cut a long answer.
- Notes of events a case `no longer sends` or `now also sends` leave out more of those that come and go by themselves: one that is new, stays a few passes and goes again (within five), and one that already comes and goes in three other cases on that target. They are in the line of events that come and go, as before.
- `why` (and the reason under a failed case) quotes the body a refused request sent, beside what the server answered, when the run kept it: up to 300 characters, with the secrets the agent masks already masked.
- The guide the MCP server and the skill serve has two new sections, `troubleshooting` `app-clock` (which of the app's own deadlines keep to real time on Lynkeus FastSim, with a kit that lists `backend-deadlines`) and `host-gaps` (`cases.nativeViews`, `cases.nativeHttp`), and says `remove:` in `app.mock`, `fresh_hosts` for state that outlives a reset, and that a `build.env` change bundles every target again.
- `why` quotes what a refused request said. A 4xx whose body the run kept is quoted from its message fields (`message`, `error`, `errors`, `detail`, `title`…), else as the body up to 300 characters; without the body, from the error the app logged once it was answered (from its JSON on, not cut at 80 characters). Such a refusal comes before any guess, and an error logged after it is no longer read as a 2xx body of the wrong shape: a payout provider's sandbox error that a backend passed through as a 422 was blamed on the body shape of an earlier answer. A 5xx says what its body said too, and so do the refusals the target rules name.
- `case run --on … brief` keeps each case's `app.dump` to one line that names the steps and the file its listing was written to (under the run's `--out` folder, else `.lynkeus/dumps/`), instead of printing the whole screen and its requests. Without `brief` the dump prints in full, as before.

- The native values notice and the host's "answered nothing for" hint shrink to their count and the calls they name when an earlier run already said the same list; verbose still says them in full. The configuration reference says `launch.epoch` holds for the whole run.
- A fixture that fails without a reason (`"ok": false` with no `error`, or one that ends at a colon, as `no JSON from create_user: ` from a server whose command died before it printed, seen on a machine under load) is asked once more, with a warning that says the server answered (so it was neither slow nor gone) and whether the second answer came back. A timeout still says the server did not answer in time, and an end that it is gone.
- `app.see: { testId, text }` on a testID several elements carry (a list's rows) reads the one in view that says the text, instead of the first one, so it needs no `nth`; when none says it, the failure lists what each says. With nothing to tell them apart by (`enabled` or `value` alone) it still reads the first in view and warns.
- An `app.wait` with `scroll: true` whose target stays inert says that `scroll` does not turn on a control the app keeps inert until something else happens (a button that takes touches only once a vertical pager reaches its last page), and to swipe the pager there first. `scroll` turns a sideways pager only to a target that sits on one of its pages, in a case as in the `wait` command; a rehearsal read it as turning any pager.
- A press lost on a busy screen is pressed once more in more places than before a route wait: before a request wait it never sent (`app.wait: { request }` after the press that should send it), before a wait for a target, and before another press whose target never came (a sheet the first press should have opened). As before, only when since that press the app went to no screen and sent nothing that changes data; for a target, also only while the pressed control is still on screen and uncovered. The case passes with a warning naming the lost press, or fails saying the press changed nothing. A rehearsal hit it as `PATCH … answered 200 before the action before this step began`: the press before the wait had sent nothing, and the only match was the earlier one.
- A `{{alias.path}}` that comes out empty says where its path ran out: `{{l.country.before.enabled}} is empty: l.country.before is null in what the step answered`, or `… has no enabled` for a missing key. A `false` or a `0` was never empty and still is not; the error used to leave a fixture that answered `null` looking like a boolean Lynkeus dropped.
- A mock rule that never matched, in an app that depends on a WebSocket client (Action Cable, Socket.IO, GraphQL subscriptions, SignalR, Pusher, Phoenix, Centrifugo), says that `app.mock` answers HTTP requests only and cannot answer a socket, when no HTTP request fits the rule. The case format reference says so too.
- A request check with `absent: true` that passes while the app made that request earlier in the case, before the action the check counts from, warns and names the earlier request: it checked only what the last action caused. `app.requests: mark` before the screen opens checks the whole visit.
- Concurrent runs no longer bundle one FastSim bundle folder at once: the first takes a lock beside it (`<folder>.bundling`) while it checks and bundles, and a second run says another run is bundling, waits for it and runs on its bundle. Four runs that each found the bundle stale bundled together (about 260 s each) and Metro's cache clashed (`ENOTEMPTY … .metro-tmp`), so runs could not start. A lock whose process is gone is taken over.
- Within one session (an MCP server, a CLI session) a reason a failure gives, the run's native values list, the line about third-party hosts a host with no network got no answer from, and the run's note about them are said in full once, `verbose` or not; after that each is one line (`· said earlier in this session, left out: …`) or left out. `verbose` still gives the whole screen and every request.
- A check whose scroll search closed the sheet it searched or left the screen says `scroll: false` first, so the line a summary cuts keeps it.
- A press on a screen with requests in flight waits up to 1.5 s for them to land first (once per screen that keeps polling). A press that still came while the screen loaded and changed nothing (no new screen, request or text) is a warning, and the next step's failure names it.
- `why` ranks a testID a few letters off the one sought (`the testID may have been renamed`) and a changed text ahead of an error the app reported meanwhile.
- `case run` names each screen cases grouped as failing alike stopped on, where it gave the first case's screen for all.
- A scroll search swipes in a column of the window clear of controls and sideways lists, so a drag is not taken as a tap on a tile.
- `cases.interruptions` fire the same way whenever the thing they clear comes up. A step that names an interruption's `see` (a wait for it, a see, a press on it) leaves it alone at every look; a wait for it used to clear it when it came up after the wait's first second. Each time one runs, the case's output says so (`⤷ cases.interruptions[0] (#unlock) was on screen: ran app.unlock`). A step that fails says which ran during it, or which was on screen and left alone because the step names it or matches its `unless`.
- A step of a flow (`app.run`) that fails is named in the case's failure, as a macro's is (`in app.passcode step 1/2 app.run …, in keypad.json step 3/3 waitFor …: …`); `lynkeus run` answers the same line.
- A request wait or `app.see { request }` that finds none says when a matching request answered before the step before it began (requests count only from there), and when no request the app made matches, the closest ones it did make.
- `why` and a run's failures give a reason this process already gave in full (in one MCP session) in one line after the rest. Only a reason an earlier answer showed in full counts: one a run folded under a target of `on` or under `evidence`, whose answers cut each case to a line, is still said in full. A request a host with no network could not send to a third-party host comes after the other reasons when the app's own backend on this machine answered.
- Event changes leave out events that come and go between passes of the same case (a support-chat SDK's call sent in one pass and not the next) and name them in one line. The first time an event goes missing is still said.
- `crawl` takes for a toggle, and leaves alone unless `--toggles`, a control inside a component named as one (`Checkbox`, `ThemeToggle`, `RadioButton`), seen by `lynkeus-agent` from this version, and a control whose testID or label says so as a word (`toggle-debug-button`).
- The "frame of a moving screen" warning names where the screen moved: the places two pictures a moment apart differ, each with the element there (`#balance ("$12.30") (x 16, y 120, 200×40 pt)`), and the `cases.stillIgnore` entry that would leave it out. With `cases.stillIgnore` set, it says which entries matched an element on that screen and that the screen moved outside them, or that none matched.
- `case impact` notes, under a case it lists by a changed text, another key of the same string table that shows the same text on that screen: the change may not make that case fail.
- The minimum-release-age hint of `init` and `headless init` on Yarn leads with the one-off `YARN_NPM_MINIMAL_AGE_GATE=0 …` command, and every exception it proposes names both `lynkeus-agent` and `lynkeus-headless`.
- The headless camera error says where `visionCamera` comes from: `import { installDefaultMocks, visionCamera } from 'lynkeus-headless/mocks'`.
- `headless init` writes the entry to `lynkeus.headless.tsx` at the app's root, outside the cases folder. An entry an earlier version wrote (`qa/headless.tsx`, `<cases.dir>/headless.tsx`) is still found and used.
- `case coverage` adds one line under its figure that says why it can differ from a team's own count: walked screens only, of the reachable ones, in this branch's route graph.
- On the headless host a request to a host outside `networkHosts` fails as an offline request does on a device, a `TypeError` that starts `Network request failed`, so SDKs that handle having no network go on.
- `app.see` on a device or FastSim scrolls to its target and fails when it is covered or under a tab bar.
- Each case on FastSim gets a host of its own; a headless host is kept per job and reset between cases (storage, mocks, clock, the app's `reset`).
- A case's `app.mock` rules last the whole case, through an app `reset` or `app.relaunch`; a relaunch on a kept headless host remounts in place, about 10× faster.
- The flaky warning compares only runs on the same target, commit and launch facts.
- `case impact` and `ci --affected` narrow by changed strings (JSON translation files and ICU plurals included), testIDs (navigator options such as `tabBarButtonTestID` too), changed cases and macros; a change to the app entry reaches every case.
- `case run` answers are shorter over MCP (`verbose` gives everything), and `case_run` and `evidence` stream a progress line per step.
- `init` adds a Metro `blockList` for `.lynkeus/`, runs the project's `eslint --fix` or `prettier --write` on what it changed, and says what to commit; `lynkeus mcp` rereads `lynkeus.config.json` when it changes.
- `fastsim_start` gives its host its own port and drives only it until `fastsim_stop`; each answer names its lane (`[FastSim iOS]`, `[iOS Simulator]`…).
- Report media is smaller: frames at most 804 px wide, films re-encoded when smaller, and `report html --embed` embeds each picture once.
- `lynkeus-agent`'s Android module compiles on React Native 0.76 to 0.89.
- `login` and `fastsim install` use lynkeus.io or the service you signed in to, not `LYNKEUS_REPORTS_URL`; `--cloud` names another.
- A call that times out while the app is busy waits half its timeout more (10 s at most) for the answer, and its message says what happened: the app's JavaScript thread was blocked (no heartbeat came) or the command was still waiting (heartbeats came), and that a press may have landed. The agent sends a `heartbeat` every second while it runs a command and names the interval in `hello` (`heartbeatMs`).
- `ci setup`'s time estimate says it assumes the backend keeps up with every host and suggests timing `--jobs 1` against `--jobs N`; `case status` stretches the time left when this run's cases take longer than their past runs, and says by how much. The guides say how many hosts a development backend usually takes.
- A text in `app.wait`'s `anyOf` that matched only part of a label (`"Google"` on a "Link Google" button) passes with a warning naming the label, as a press on part of one does; it ended the wait on the screen before the one the case meant.
- The jobs warning counts the hosts each target really starts: as many as its jobs, never more than the cases it takes. Its advice is the most jobs that fit the cores over all targets: on 10 cores, two targets of 95 cases and one of 2 now get jobs 4 (160 s) instead of jobs 3 (181 s).
- `status` checks the Metro on port 8081 only when a project target loads the app from it: with `cases.targets` all FastSim or headless, another project's Metro is no failure.
- An analytics event that flips twice between passes of a case is one that comes and goes, whichever way it flipped first. One new in one pass and gone in the next used to be said as "now also sends" and then "no longer sends" before it was grouped.

### Fixed

- A FastSim film no longer sits on a still screen while the steps go on. The host films by the app's clock, which jumps ahead while the app waits, so a 78 s case gave a 117 s film that stood still for 99 s of it. The still stretches are cut (with ffmpeg installed), each step keeps a moment of its own, and `videoS` moves along. Each step's `ms` is still the time it really took.
- `app.biometrics: { next: [success] }` in a case gives the prompt that answer: the list reached the host as one text, so every prompt was refused.
- `app.press` with `contains: true` scrolls to look for the text or testID, as a press by the whole one does. It failed when the element was further down the page.
- The website documents `case run --left`, `LYNKEUS_LAUNCH_ARGS_DIR` and the steps that answer Face ID, scanners and photo pickers.
- The coverage guide no longer calls a Face ID prompt or a QR scanner a blocker: it names the steps that answer them (`app.biometrics`, `app.scan`), and the capabilities page names them too.
- A press before an `app.wait: { request }` that never comes is no longer made a second time when it changed what the screen says: on a keypad it typed the digit twice.
- `app.see: { testId, text, absent: true }` right after a screen comes waits up to 1.5 s for that element, which passed before it was drawn; when it never comes the step passes with a warning that says so.
- A failing `assert` whose path reads nothing names what the answer holds where the path stops (`loans is undefined (the answer has cash_advance, wallet)`).
- `case coverage` no longer counts a screen as walked when the only step that names it checks that it is absent.
- A `case run` stopped (its budget, `case stop`, a cancelled call) while it made a FastSim host ready no longer starts that host. It stayed up, belonged to no case and dialed the driver of the next run on its port, whose steps then landed on another case's app.
- The app's own native version constants are found in source written without semicolons.
- `app.wait` with `scroll: true` is held to the wall clock on FastSim, as other waits are: it gave up as soon as the app's own clock had run its time, before the backend's answer arrived.
- With pictures on, a step's requests and logs are kept with that step: those of the wait after it were told as the step's own.
- `optional: true` on a socket rule (`app.mock: { socket }`) silences the warning that nothing matched it.
- `app.swipe: { from, to: [201, 640] }` (or `{ x, y }`) reads as the point. It looked for the list's text and failed with "is not on screen".
- A run on two targets no longer says "Another app attached on port …" when each host has a port of its own: the last app was remembered across ports.
- A case that fails after its steps were edited says so in `case run`'s answer and in `why`, as the guide says: the line was only in the run's folder and its report.
- The short answer of a failed case also gives the reasons its screen does not show: the backend refused the app's version, a commit changed the text it looks for, a write answered 2xx and failed. One cause under many cases is said once.
- `case run` lists every case file whose YAML cannot be read, with the other problems found before starting a host, instead of stopping at the first. An error in the frontmatter names its file.
- `case impact` says when no case names the testID of the element a changed text stands on: the cases it lists for the text may check another element that says the same.
- A failure on a testID cut short (`#row-` for `#row-42`) names the ones on screen that begin with it.
- A step the fixtures command never answered is no longer explained with the app's requests and native modules, and `why` names a slow backend when three or more requests took 5 s or more before the wait ended.
- `why` always gives in full what the failing step looked for: a second failure with the same words, in the same session, got `said earlier in this session, left out` in its place.
- A missing text names the source line that changed it when the change is already committed: the source is compared with the commit the case last passed on, and not only with uncommitted changes.
- `why`, and the reasons of a case that failed, name a write answered 2xx whose body says it failed (`"status": "canceled"`): the error the app then shows read as a bug of the app.
- The guide covers WebSocket mocks, lists in a mock's `patch`, every `assert` matcher, `app.event`, `matrix` objects, in-app browsers on FastSim and what runs before the app starts; it no longer says that `--on` refuses `--ports` or that FastSim records no touches.
- `why` leaves out the requests that fail in most passing cases on FastSim too: it looked them up under another target name and found none.
- `fastsim start` says when a request went out with a native constant FastSim does not know, which only the host's log did.
- `case impact` finds the cases that name the testID of an element whose text changed when the file names the key under a namespace (`useTranslation('home')`, `t('withdraw')`); it found them only for whole keys.
- An optional press whose target is absent spends no more than its `timeoutMs`; a short one was ignored while the screen kept changing.
- The note on a swipe that changed nothing suggests the other axis.
- The note on a write that may have undone a mocked read covers routes with `*` or `**` (`GET **/user`).
- `user: p.user` in a fixture step reaches the server as that user's `user_id` without `cases.refs` too. It was sent as the text `p.user`, and a server that ignores it acted on another user.
- `app.mock` with several methods in its route (`^(GET|PATCH) /user`) is refused, with a route for each; it matched nothing.
- `why` no longer blames a missing element on a request that fails the same way in at least half of the cases that pass on that target.
- `case impact` no longer takes a step's words for the number a changed text holds: "Send only coins via the main network" is no check of "Send {{amount, currency}} via".
- After `app.relaunch`, a request a mock answered could be reported as one that "went to the network" when it was still waiting for its answer as the case's mocks were set again. It is judged once it has its answer.
- The screen listing writes `~disabled`, like `~covered` and `~inert`: `!disabled` read as "not disabled".
- A failure no longer says a press "sent no request that changes data" when that request was answered a moment later.
- `case impact` takes a changed text inside a longer one only as whole words in the same letter case.
- With two controls of one testID, `why` explains the one on screen, not the one behind a sheet.
- A macro's failing step is named with its parameters filled in.
- A headless host that runs without its app says what its log says threw, and names `headless doctor`.
- `case coverage` no longer reads the writes read-only smoke refused as states to build.
- `crawl` from a layer as the map names it (`Home.Main#withdraw-button`) opens its screen and presses the control, instead of taking it for a screen behind the sign-in.
- The file `app.dump` keeps has the whole screen and every request. It used to be cut as the printed answer is.
- `evidence` says when a target kept no frames, as on headless. It used to say that none looked wrong.
- A sign-in renewal that the network cut says to try again. It used to say that the sign-in had ended and that only a person could sign in again.
- `status` says when the saved sign-in has ended. It used to show FastSim as ready, and the next run was refused.
- The short checks `status` and a run make no longer cut a sign-in renewal at 4 seconds, which could end the sign-in.
- The README `case init` writes says that `on: ios` and `on: android` never run on FastSim, and that `platform:ios` and `platform:android` do.
- `app.back` closes a sheet that covers the whole window by dragging its handle down. It used to go back on the screen under it and leave the sheet open.
- `app.swipe` on a thin target, such as a sheet's handle, starts on it. It started 8 points in, which is past a handle 4 points tall.
- `app.see: { route }` on a screen the app opened and left at once says so. The `app.wait` before it had passed on that visit, and the failure read as if the wait were wrong.
- A press is no longer sent a second time because the app sent hundreds of requests after it. The agent kept the last 200, so the press's own `POST` could leave the list, and the runner took the press for lost and repeated it. The agent now drops reads first, and the runner does not repeat a press when the list may be cut.
- A mock rule that never matched because a shorter rule of the case answered its request first says so, instead of that no request had its path.
- `app.back` with a tall sheet open went back on the screen under it: it now closes the sheet by the strip left above its card too.
- `testId: "#save"` in a step is read as `testId: save`: with the `#` of a target it matched nothing.
- A headless host whose app throws as it loads (a package built on Nitro with no mock) stayed alive, and the run waited `--host-timeout` (10 minutes) to say only that no app came. The host exits, and the run ends at once with the error, its cause and the fix.
- A wait whose target came just after it ended was reported as "never in the tree" and put down to a failed request. It says the target is on screen now and that the wait needs a longer `timeoutMs`.
- `inspect` and `assert` by a detail one user alone has (`username`, `email`, `phone`) also sent the id of the user before, which a fixture server may rank first: the answer was about another user. They send the detail alone now.
- `app.type` with no target on a screen still changing split the text between two fields. It waits for the screen to settle first, and stops with both fields' names if the focus still moves.
- `app.type` into a code field that takes no touch and lost its focus (after a wrong code) failed after 5 s. It presses the control around the field, as a person does.
- A macro given an alias whose user is one level down says how to pass it (`as: p.user`) instead of only that it is empty.
- `app.dump` numbered its step without the setup made ahead of the app's start, so one step had two numbers in a failed case's answer.
- The map and `case coverage` missed routes in React Navigation's short form (`Detail: DetailScreen`, `{ DetailScreen }`) of an object-built navigator: they were unknown to `map show` and not counted.
- `case run --on` refused `--ports`. It takes them now, one per job on each host target; without them free ones are still picked.
- A failed case blamed a wait of an optional press that was skipped (`the last command that failed was waitFor…`), and `status` named the driver's usual port while the app attached was on another.
- `app.press: { text, contains: true }` inside a bottom sheet could press the sheet's scroll view, which reads all its rows as one text, and nothing happened. It presses the row.
- On FastSim, a case with evidence could fail where it passes without: on a screen where something always moves (a ticking balance), the wait for each step's picture spent seconds of the app's clock, and a toast was gone before the step that looks for it. A wait for a target and the `app.see` steps right after an action now run before that action's picture, and share it.
- `headless init` left an app's own jest config without Lynkeus's packages in `transformIgnorePatterns`, and the first headless run failed until `headless doctor --fix`. It adds them itself.
- `app.back` and `back` with a sheet or a modal open went back on the screen under it and left it open. They close it first, by a tap beside it, as they already closed a drawer.
- A route wait that ran out after a press that only turned an intro or a carousel to its next card said the press did nothing. It says what the screen shows now, and to press until the last card.
- `app.type` and `type` into a field covered by the keyboard another field left up, or by a footer that rides on it, no longer wait 3 seconds for it to clear first: typing closes the keyboard itself.
- `crawl` started while the app was still launching found a splash with nothing to press and ended at once with `0 presses on 0 screens`. It waits up to 10 seconds for a first screen with a control, and an answer with no press names the screen it stood on.
- A headless host of a run with several targets or jobs that did not start said only `● Test suite failed to run`. It now says what the suite threw, or what `headless start` made of it.
- `case run` with a case named more than once, or together with its folder, counted it once per mention though it ran once.
- Two case runs started at the same moment by one MCP server no longer pick the same host port, which made the second one refuse to run.
- With `cases.refs`, a fixture step that passes a user's own detail (`username: "{{a.username}}"`) is sent with that user's id, not the latest user's.
- A press that lands while something scrolls by itself (an autoplaying carousel) is pressed again: React Native hands the touch to the scroll view and the control never hears it. The case says so in a warning, since a person's tap can be lost the same way.
- A press the app dropped while its screen loaded is pressed once more also when the screen has something that changes on its own (a counter, a carousel).
- A `brief` failure keeps the line that says a WebSocket push may have undone a mocked answer, with the `app.mock` that keeps it out.
- `app.press: { testId, text }` presses the first of several rows that share the testID; it read that row and pressed the last one, or failed with "No element matches".
- A step that fails after a press was repeated says what the repeated press sent and how the server answered, instead of always saying it sent nothing.
- Optional presses of one absent target in a row (a passcode key pressed four times) wait for it once, not once each. A sign-in macro that ends so took about 6 s on every case of a screen that keeps changing.
- `why` with `run` explains the failure that is not a known bug when the case failed on several targets.
- `case coverage` names the macro that already says the steps several cases open with when it takes the alias as a parameter, and how to call it (`- app.login: { as: p.user }`). It proposed a new macro with the same steps.
- `user: u` in a fixture step or an `assert` works with no `cases.refs`: it is sent as the `user_id` that `u` holds. It was sent as the text "u", and a server that ignored it acted on another case's user. `refs` still gives a step that names no user the latest one.
- A FastSim bundle made by another version of FastSim than the one that runs it is bundled again first, and the run says so. Such a bundle carries the native modules of the FastSim that made it, and the app could crash as it started.
- A request a case's hold kept until the app gave up on it (its own timeout) is said as such, with how long the app waited: it was listed among the requests that `went to the network`, though nothing was sent. And a request the app sends after `app.relaunch` before the case's mocks are in force again (on a device, or for a `patch`) is a warning of its own, where it could go unsaid.
- A fixture that times out no longer shifts the answers of the ones after it: the late answer was taken for the next fixture's, and so on for the rest of the run, so cases got another case's user. The next fixture now asks on a new connection. Each request also carries `request`, and a server that repeats it has answers to other requests passed over ([docs/FIXTURES.md](docs/FIXTURES.md)).
- `app.press`, `app.see` and `app.wait` read `{ testId, text }` the same way, with or without `contains`: the element with that testID (or whose testID holds it) that says the text. `app.press` failed with `No element matches … inside any text` on a target `app.wait` had just found, only the first of several rows was looked at, and `app.wait` refused a `testId` with a `text`.
- `app.swipe` on a target waits, as `app.press` does, until the target holds still and nothing covers it: right after the press that opens a sheet, a slider in it was dragged while the sheet still slid in, and nothing happened. A swipe whose target slid away across its direction and that did nothing at all (no render, request or new screen) is made once more, with a warning.
- A sheet or modal the app opens by itself while `app.see` or `app.press` scrolls to look for its target no longer counts as leaving the screen: the scrolling stops and the step keeps looking, the new sheet included, until its `timeoutMs` (a press with none waits 3 s).
- A scroll search with a sheet or modal open no longer closes it: a target not there yet gets up to 3 seconds to arrive before anything scrolls (content that loads after the sheet opens), a swipe starts on the sheet and never on the backdrop around it, and there is none when no such point exists. A layer with no testID is recognized when the screen behind it renders again; the search stopped and said it had closed the sheet when it had not.
- `case coverage` counts only runs on the targets a case must pass on (`cases.targets`, or its own `targets:`). A headless run in a project that declares only FastSim or devices replaced the record of the last run that mattered, and one that failed there took its screens out of the figure. A pass off the targets still tells `case impact` which screens the case goes through, when nothing better does.
- The note about cases that failed on a kept headless host starts with what to do (`run again with --fresh-hosts (fresh_hosts over MCP)`), counts them and names at most five; `brief` cut it before the advice. It no longer counts a case that only followed its own first attempt, or one that passed on retry.
- `case init` names the folder of `cases.dir` in its next step, in the reference it writes and in the fixtures command it adds to the config; it said `cases/` whatever the folder. A config that only names the folder gets the rest of the cases setup, as one with only `targets` did.
- `{{alias}}` with no path is the whole answer the step kept (`exec: "echo '{{c}}'"` after `app.call: { …, as: c }`), as JSON inside a longer text. It went out as the literal braces, with no error. A name no step kept still stays as written.
- An `assert` without a matcher Lynkeus knows (`between`, a typo) or without `path`, in a case or in a macro it calls, is refused before the run and in `--dry-run`, naming the keys it has. It failed only when its step ran, after the whole setup.
- `case_impact` and `case coverage --base` no longer list a case for a changed text it only hands the app: a push it sends (`app.notification: { title: "Reward" }`), a mock's body or what `app.type` types. A case counts where a step looks for the text on screen (`app.see`, `app.wait`, `app.press`, `app.swipe`, `app.type`'s target), and part of a text counts only with `contains: true`, as the runner compares whole texts otherwise ("Reward" no longer reaches "Rewards earned").
- A run whose app had not attached relaunched the app on the first booted Simulator that had it open, even when the project names another device (`--device`, `LYNKEUS_DEVICE`, the config's `device`). It could restart a teammate's app on a Simulator the run was never asked to use. The relaunch now touches only the named device, where an exact id or name wins over a name containing it. On Android it touches only the devices Lynkeus may use.
- A case that calls an app's own `stores` command and expects its fields (`app.call: { command: stores, expect: { session.loggedIn: false } }`) runs again. Since 0.7.7's pre-check it was refused before any host started, as if `stores` could only be the agent's list of observed stores. Now only an answer that is that list gets the hint on how to read one store.
- `app.mock: clear` clears the case's mock rules, patches and holds again, as it did in 0.7.6; the same goes for the other words `lynkeus mock` takes as flags (`app.mock: list`, `app.mock: release`). Since a bare `app.mock: "/path"` became a rule kept across an app reset, such a word was taken for a route named `clear` that never matched, and the earlier rules kept answering.
- `app.wait` for a text field (`app.wait: "#otp-input"`, `{ target }`, `anyOf`, `enabled: true`) no longer times out with "it is in the tree but inert" on a field whose touches are off by design, such as a one-time-code input kept under its digit boxes with `pointerEvents="none"`: `app.type` fills such a field without a touch, and `app.see` already found it. A wait for a button or another control still waits until it takes touches.
- `app.type` with a `target` on a Simulator, emulator, phone or FastSim waits, within its `timeoutMs`, for a field that is in the tree but takes no touch yet (`~inert`, as a code input on a screen still sliding in reads), until it takes a tap or holds the focus, as `app.press` waits for its target. It typed at once and failed with `No focused text input`. A field that stays inert without the focus fails once the wait runs out, naming that it stayed inert; one kept under its digit boxes that holds the focus is still typed into at once, and the headless host still types into such a field without the focus.
- `app.type` with a point for its `target` (`target: "201,229"`, a field with no testID) types there at once. It spent its whole wait (5 s) looking for a field at the point, which no lookup can name.
- `app.press: { x: 370, y: 437 }` (and `target: { x, y }`) presses that point, as `app.press: "370,437"` does; it passed `case run --dry-run` and then failed with `app.press needs a target` when the case ran. A press that names nothing to press is now refused by `--dry-run` too.
- An interruption's `unless` no longer reads the request a step waits for: `unless: "numpad|passcode|pin"` left a passcode prompt in front of `app.wait: { request: "POST /api/pin_verifications" }` alone, as `pin` is in the path. It reads the step's targets, texts and testIDs, as it already left routes out; the reference says it matches anywhere in them and that `\bpin\b` is the word alone. The timeout of a scroll wait for a target on another page of a pager says the wait ran out while it still scrolled this page through, instead of that a scroll does not turn the pager.
- `app.type` with a `target` no longer spends its whole wait (5 s) on a text field drawn under views of its own, such as a one-time-code input behind its digit boxes, which reads as inert and takes keys all the same: a field is typed into as soon as it is listed. When a step's wait for its target does run out, the slow-step warning says what the target was still short of (`stayed inert`, `was never listed`) instead of a list of every condition.
- A request wait with a `status` that runs out says what the matching request answered: `no 201 POST /api/accounts within 15000 ms; it answered 500` (it said only `no 201 …`, while the same wait without `status` named the 500).
- An `app.mock` route (and `lynkeus mock`) takes the same wildcards as a request wait: `*` for one path segment or part of one, `**` for any number of them. `POST /api/steps/*/complete` used to look for a literal `*` and never matched; it now matches whatever id is in the middle, on every host and agent (Lynkeus sends the hosts the regular expression it means), and a warning names the rule as the case wrote it.
- A case's first `app.mock` steps (those before any other step that reaches the app) answer the app's first requests on a host the run starts for the case (FastSim, with a kit from 2026.12.16 on, and headless with `--fresh-hosts` or `--host-command`): the run hands them to the host as it starts. A request the app sent while it loaded, before its agent attached, used to reach the backend, so such a case passed or failed by timing (1 run in 4 on FastSim iOS). `app.relaunch` on such a host does the same with the case's rules at that point. A rule with a `{{…}}` value, under `on:`, or after another step still starts when its step runs.
- `app.press` with `contains: true` on a text a field holds as well (a search box with the words typed into it) presses the first element that says it, a result row, instead of waiting on the field, which has no text to press by, and failing with `No element matches … inside any text`.
- A failure's reasons no longer end with "the last command that failed was …" when that command is the failing step itself restated (the wait that timed out for the same screen) or one tried before the app reached its screen (an optional step on the way), in a case whatever its failing step looked for (a request wait, an `absent` check); a bare `why` after a command still names the last command that failed. A refusal (4xx) is no longer listed beside a testID or text the app renamed, which explains the miss on its own.
- `case impact` no longer counts a case for a changed string when the case names, exactly, another key's text that differs from it only in letter case ("Account Summary" beside a changed "Account summary"). Text checks still ignore case; a case written in the changed text's own casing still counts.
- A press lost on a busy screen no longer fails the case silently at the next route wait: when an `app.wait` for a route times out right after a press, and since that press the app went to no screen and sent only `GET` requests, Lynkeus presses the target once more and waits again, with a warning naming the lost press. If that fails too, the error says the press changed nothing.
- `app.see` with `testId` and `text`, `enabled` or `value`, on a testID several elements carry, reads the first one in view (not covered) instead of the first in the tree, which could be scrolled away and said `says ""` while the listing showed the right text. The warning says which one it read (`nth`).
- `case coverage` no longer counts a screen as walked when the only case naming it fails before reaching it (a failing `app.wait` for it). `case run` keeps a failing case's record in `.lynkeus/seen` with the step it failed at, and coverage counts only what that case reached before it; such screens are listed apart (`failing` in `--json`).
- `app.type` with no `target` while no field has the focus, or into a field drawn under another view (`~inert`) that never took the keys, fails with `nothing was typed: no field had the focus` when nothing on screen changed. It passed with the field unchanged.
- `app.press` on a control taller than the window whose center is on screen (a full-width card scaled past the screen edges) presses it at once. The step read it as cut by the window's top edge and scrolled toward it; the scroll's finger landed on the card, the app opened what it leads to, and the step failed with `the app went to … before the press touched it`. A press whose target a touch before it (a scroll toward it) landed on, sending the app on, now passes with a warning saying so.
- An `app.mock` or `patch` route anchored with `^…$` matches on a Simulator, an emulator, a phone and FastSim. The agent read a request's path through React Native's `URL`, which adds a trailing slash to a URL with no query, so `GET ^/api/user$` never matched `/api/user`, and a patch set before a sign-in looked lost.
- A patch that never matched or changed nothing is said under the case's line in `case run --on`, and a patch that never matched is among the reasons of the failure. It was only in `cases.jsonl`.
- A request wait that runs out takes a matching request sent in time that is still waiting for its answer, and gives an app still busy with the step before up to 3 s to go quiet and send it, as on a loaded machine. Its failure no longer says no request the app made matches when one is in flight: it says how long ago it was sent.
- `app.wait: { what: <route>, gone: true }` ends once that route is no longer the screen in front. It waited for the route to leave the navigator's path and timed out after the app had moved on.
- A `crawl.login` macro (and a `cases.interruptions` entry run by `crawl` or `smoke`) can call the project's fixtures: the command starts `cases.fixtures` the first time it signs in. A fixture step there failed with `the project declares no fixtures`.
- `case run --on` with `brief` keeps the first lines of the screen a case failed on under its line, so a failure needs no `why` call to see what was there. `verbose` names at most a dozen native values the host could not answer, and how many more.
- On FastSim, which reaches only this machine, a request to another host that got no answer is no longer a new third-party error of every case: the run says once which hosts the cases asked for. A real answer that failed (a 429) still counts.
- `evidence` and `case run --video` warn past one filmed host per four cores, and `evidence` says it in its answer: a filmed host also encodes its film, and 8 jobs filmed on 10 cores failed cases that pass unfilmed.
- `case run` warns when it starts more FastSim or headless hosts at once than the machine has cores (`jobs` times the host targets in `--on`), and says the jobs that fit: past about one host per core more jobs made runs no faster, only slower per case and with more second attempts.
- A pushed run no longer calls a case `fixed since the run before` when the case is not in it: a case that failed the run before and did not run now is listed as `failed the run before, not run in this one`, and `--json` has it under `changes.notRun`.
- `evidence` says in its answer when the run stopped before every case ran (its budget, `case stop`, a run that could not go on), with each target's `N not run` and the cases left out. Only the end of `answer.txt` said so.
- `case coverage` (and `case impact`) no longer counts a screen named only in a macro's conditional block (`when`, `unless`, `on`) as touched by every case that calls the macro: such a screen counts for a case only when its last passing run went through it. A sign-in macro's branch for switching users made its screens look covered by nearly every case.
- `app.wait: { request }` and `app.see: { request }` read a `?` part as query parameters the request must hold, in any order and among others (`GET /api/rates?to=USD`, `to=*` for any value). Such a step used to compare the query with the request's path and never matched.
- `why --run <folder>` (`run` over MCP) heads its answer with the lane of that run, read from the folder's `run.json` or its name (`[FastSim Android]` for a `fastsim-android` folder), not with the lane of the app attached now; `--on` finds a target's own folder too, and a folder outside the project is named whole instead of as a climb of `../`.
- `case coverage`'s macro hint no longer offers a macro that reads an alias each case makes in its own setup (`{{p.phone_national}}`) as if the macro had it: the alias is a parameter of the same name (`- app.createGoogle: { p: p }`, with `{{param.p.phone_national}}` in the steps), an alias handed to another macro included. The macro is named after what its steps do: the last press that signs in, signs up or creates something, else the screen they stop on (`app.goToHomeMain` only when nothing moves on from it), else that screen and the last press.
- `app.call: { command: stores, expect: { session.loggedIn: false } }` fails in `--dry-run` as in a run: `stores` is the agent's own command, and without `params: { name }` it answers only the names of the stores the app observes, so no store field can match. A run's miss on `stores` lists the stores the app observes and how to read one.
- `fixtures describe --search` (`search` over MCP) answered nearly every command for a search holding a word most of them share (`create_user country` split into `user`, a param they all take). The name of a command finds that command, words most commands hold count only when nothing rarer is asked for, and the best matches come first.
- A press the app answers with no render and no request in the second after it is a warning (`app.press #withdraw changed nothing: …`), and a failure in the next step names that press first. It used to pass without a word unless it came on a loading screen.
- An interruption's `unless` matches what a step shows (its targets, texts and testIDs), not the routes it names: `unless: "pin"` no longer leaves a lock screen up during `app.wait: Profile.ChangePin`.
- A request wait whose lone `*` misses a request under its path (`POST /api/loans*` and `POST /api/loans/12/accept`) says first which `**` pattern matches it, before the closest requests, so an answer cut to one line still says it.
- A teardown step that failed (a fixture that answered `ok: false`) is said under its case on each target of `--on`, `brief` or not; a passing case's line used to drop it.
- `status` says an attached app runs on a FastSim host (`an app is attached (ios, on a FastSim iOS host, port 8123)`), so it is not taken for a Simulator that is up.
- `why`'s "nearest there" ranks the words that say which control an id names over the kind it is (`button`, `item`) and words few controls share over common ones: `#limits-item` for a missing `#card-limits-button`, not `#header-back-button`.
- `evidence` keeps each attempt of a retried case in its own folder (`<case>.2/` for the retry), each with its own contact sheet and film; the first attempt's frames were filed under the retry. `answer.txt` holds every flagged frame of every attempt, and the answer's count of flagged frames agrees with it.
- Waits on FastSim are held to the wall clock: the app's clock runs ahead there, and a wait could give up after a few hundred real milliseconds of its `timeoutMs`. When the agent's deadline passes early, it is asked again for the time left.
- A request regular expression whose method is an alternation (`^(PUT|POST) /x`) never matched: the method was read as a word.
- An `app.see` or `app.press` scroll search that leaves the screen (another route, or the sheet it searched closed) stops there and says where the app went, instead of searching on the new screen.
- `assert` with `includes` given an object matches it field by field against the record (or each record of a list). It used to compare both as "[object Object]", so any object passed.
- `evidence` with a case file that does not exist answers `✗ evidence: no such case file: …` and says no case ran. It used to answer that no report.html was written and that no frame looked wrong.
- `why` with `case` always gives the screen at the failure and the failing step's own cause, as the run read them, before its reasons. A reason said before in the session still folds to one line, but the answer is never only that line.
- Native calls a FastSim host answered nothing for (`CameraDevices.getConstants()`, a config module's `getConfig()`), which the host wrote only in its own log, are in `case_run`'s answer: one line names them all (what `brief` keeps), each with how to answer it in `cases.nativeMocks`, the cases that hit it and, for constants, the keys the module's package declares. A failed case and `why` list the ones of that case.
- `smoke` opens a screen in the stack of a tab of a navigator built from one object (`tabs: { 'Shop.Orders': { stack: { 'Orders.Main': … } } }`): the route graph keeps the tab around it and the variable the navigator is built in, so the screen is reached as `navigate('Shop.Tabs', { screen: 'Shop.Orders', params: { screen: 'Orders.Main' } })`. `nav` uses the same chain. A screen its navigator declares only under a condition (`{isTester && <Stack.Screen …>}`) that does not hold says so instead of "No mounted navigator has a screen named …". The route graph is built again once for this.
- A macro entry `{ "on": "has:<command>", "do": { "app.call": … } }` no longer fails the case before it runs on an app without that command: a call under any `on` is left out of the unregistered-command check. The case format and configuration guides now document `has:` in macros.
- A flow's `launch` step (`{ "clean": true }`) on a FastSim host resets and starts the app again through the host; it failed with `launch needs an appId`.
- `case run --dry-run` with `--jobs` (`case_run` with `dry_run` and `jobs`) no longer asks for a driver port per job: a dry run starts no host.
- A request written as one regular expression with its method (`^GET .*/cards$`) matches; the `^` was read as part of the method, so it never did.
- A mock rule that never matched names the real reason: its `times`, a native HTTP client the rules do not answer, or a reset or relaunch between the mock and the request. It no longer blames a native client or a relaunch by default.
- `app.wait: { anyOf: [...] }` treats a dotted name (`Welcome.Main`) as a route, and reads the screen on show before deciding a capitalized word is a text, so route names work before a crawl writes the route map.
- `case impact` counts the screens of the cases a string-table change reaches (the route each is on where it checks the text), not 0.
- `why` after a text that is on no screen and in no file of the app's source says the text was likely renamed, with the texts that stand in its place, before anything else; a background app error is then listed as likely noise, and the native-HTTP notice is left out.
- On FastSim and headless, a command that times out while the case has put the app in the background no longer says another app is in front; after a long `app.clock` advance it says the host was still running the timers due in that span.
- `crawl` no longer reopens a remembered screen by name when it needs route params (smoke and the route map know which ones do). It goes back by pressing or leaves the screen, and says so, instead of opening it without params and crashing the app (`Cannot read property 'amount' of undefined`).
- `app.wait { target, scroll: true }` and the plain wait now wait until a slider or a slide-to-confirm view takes touches, as for a button. Only texts and images are exempt. A swipe on `#slide-to-confirm` right after the wait no longer goes nowhere.
- `report push` retries the run's finish call once when the service answers 500. The first push of a run failed with `finishing the run: the service answered 500`, and a second push succeeded.
- A press whose target arrives up to 2 s after the press's wait ran out (a loaded machine) is pressed then, with a warning to give the step a longer `timeoutMs`. It used to fail with `No element matches` while the failure screen showed the element.
- An `app.mock` `body` written as a YAML list or map is sent as that data. It used to be read as a list of targets and refused.
- `app.see { text, absent: true }` that fails because a longer text still holds the words (`text` matches part of a text) says which text holds them, and to check by testId.
- A FastSim case that fails with `App disconnected mid-call` or `the app is gone` names the host's last JavaScript error, a native module's missing `getConstants` with the `nativeMocks` entry to add, or the FastSim call left unanswered, and the host log's path.
- `why` on a missing amount (`$500`) names the closest amount on screen (`$50.00001738`, "the amount may have changed"). When the screen shows a look-alike of what was sought (another amount, a reworded text), the data came, so the app's own errors (a tracking SDK, a push token) are no longer named as the likelier cause.
- `case run --verbose` gives every failed case its own detail when several fail alike, instead of one detail for the group.
- Interruptions (`cases.interruptions`) now fire during `app.wait { request }`, so a passcode prompt no longer stalls a request wait until it times out.
- `smoke` on FastSim, which has no outside network, no longer counts a remote image that got no answer as a screen problem, and says each problem once.
- `init` puts `lynkeus-agent/babel` on a line of its own in a `plugins` list written one entry per line, with no trailing space.
- `headless doctor --fix` answers with what it changed and points at a new `headless doctor` for what is left. It used to print the whole report it read before the change, which repeated the run without `--fix`.
- A warning a case gives twice in the same words (a press on part of a label inside a macro) is said once. In one `case run` answer, a warning or a `why` reason already given for an earlier case is not repeated under each later one; `--verbose` repeats them.
- A failure on FastSim lists third-party requests that got no answer (no network on the host) in one line naming their hosts, instead of among the last requests, where they pushed out the app's own.
- A target on another page of a pager or a paged carousel says how to reach it: press its tab, or drag across the pager with the `app.swipe` coordinates given.
- On FastSim and devices, `app.press` on a target that sits on another page of a horizontal pager (`pagingEnabled`, a `ViewPager`, a carousel of slides) turns the pager to it and presses it. It scrolls this page first, as the same control may be further down it, then drags across the pager a page at a time towards the target, up to 10 pages. `app.wait { target, scroll: true }` does the same. A press on a carousel's second slide used to fail with `on another page of a pager`; that message now comes only when turning the pager did not bring the target.
- `app.wait` on a control (button, field, switch) waits until it takes touches, as `app.press` needs, instead of passing on one under a view that takes none (a pager page still landing) and leaving the press to fail. A control that stays inert times out saying so.
- `case run --on targets` says how many cases each target skipped (`3 skipped (not among their targets, out of the count)`), and `run.json` keeps them under `totals.skipped` and `skipped`. They were already out of the count, but nothing said so.
- `case impact` no longer counts a case as naming a changed text through a setup fixture's arguments (`card_type: virtual` matched a title containing "virtual"). Only `app.*` and macro steps count, and each case listed for a string table names the text, the file and the step that names it.
- `crawl` no longer stops as if signed out when a screen inside a navigator that is not open now (another tab bar's tab) cannot be opened by name while the screen it started on still opens: it leaves that screen and goes on, and its summary lists it.
- `map plan` and the ways `case new` drafts no longer follow a back or close control, or one seen leading from one screen to several, as a fixed edge (`intro-back-button` once led to an unrelated screen).
- `app.type` on something that is no text field and holds none (a keypad drawn as buttons) fails, says to press the keys, and types nothing, instead of passing with the keys sent nowhere.
- A target covered by nothing the app drew while a field has the focus is named as under the software keyboard, with how to close it (`app.call: { command: dismissKeyboard }`), instead of `covered: something is over it`.
- `case run --dry-run` (and `case_run` with `dry_run` over MCP) no longer waits for an app. After each case it asked for the attached app, so with none attached every case waited out the attach timeout (15 s): a suite of 80 cases sat silent for 20 minutes at 0 % CPU. It now parses them all in well under a second. Listing booted Simulators and adb devices gives up after 30 s, so a wedged CoreSimulator or adb server cannot hold an attach forever.
- A route wait that passed on a screen the app then left (it opened and bounced back) warns `app.wait Card.Main passed on a visit: … ms later the app was on Home.Main, where the steps after the wait ran`, checked at each step until the next action and at the end of the case. A wait for the next route (a splash, then the screen after it) is not warned about.
- `case impact` and `ci --affected` no longer count a file whose working-tree content is what `base` itself holds, wherever the branch left `base`. A snapshot commit of an uncommitted Lynkeus setup given as base now leaves only what differs from it, as `git diff <base>` does. The answer names the commit the diff starts from when it is not `base` (`--json`: `from`), and "every case is affected" says when the file that caused it is not committed.
- A press whose target was gone because the app had already moved to the screen that control leads to (a scroll toward it that the host took as a tap) passes with a warning, when an earlier run saw that control lead there. Otherwise the error says which screen the app went to during the step, before the press touched it.
- `app.type` into a field the keyboard covers closes the keyboard and uncovers the field before tapping it, instead of tapping a key into the field that had the focus. When another field still has the focus after the tap, the step fails naming it, and nothing is typed.
- `crawl` and `smoke` on a host started by `fastsim start` name the JavaScript error that crashed the app (from the host's log), where they said only that the app was gone. After such a crash, `smoke` starts that host again on the same bundle and goes on: the fix for FastSim relaunched through the agent, which a crash takes with it.
- `status` counts the cases in subfolders of the cases folder (`cases/smoke/…`), as `case run` finds them. It said "✗ cases to run" for a suite kept in folders.
- `smoke` closes a permission prompt by its deny button in the device's language (Spanish, Portuguese, French, German and Italian besides English), stops at the first prompt it cannot close with how to grant it beforehand (`os permissions grant camera`), instead of relaunching the app behind it for every route left, and no longer opens navigators: their screens are opened, and the answer lists the navigators left out.
- `why --on android` (or `ios`) with the other platform's app attached heads its answer with the lane of the app it read, not the attached one's.
- An app on a Simulator, emulator or phone built without the Lynkeus native module is named as such (`iOS Simulator, without the native module`) instead of "headless" or "a host (FastSim)", and `status`, `case run` and `--on ios` refuse it with the rebuild command; `status` names the attached app's bundle id. The agent's `hello` carries `backend` to tell it from the headless host.
- `setup` and `status` refuse a Metro on the port that serves another project (another worktree), naming the folder it serves; `setup` said "already running" and the app never attached.
- `smoke` runs on FastSim and the headless host. After a route breaks the app it starts the app over through the host (FastSim runs the app's JavaScript again in its own process, the headless host mounts it again), keeping what it stored, with no app id: it stopped with "no app id to relaunch", and given one ran `simctl` against the host. `crawl` restarts a FastSim app the same way, and `app.relaunch` on a FastSim host the run did not start (`fastsim_start`) relaunches the app instead of calling the app's own `reset`. Phones, Simulators and emulators relaunch as before.
- `smoke` leaves out a route whose params type is a union of objects that each require a key (`{ id: string } | { item: Item }`, a multi-line union in a quoted route map too), and one whose screen tests `'id' in params` before a ternary. A route an earlier `smoke` run found throwing or crashing the app without params is left out of later runs, said so, until you name it exactly.
- A `nativeMocks` entry that gives a module's constants as one object (`"Module.getConstants": { "result": { … }, "sync": true }`, or `{ "value": { … } }`) now reaches the app on Lynkeus FastSim: each constant also goes to the host as its own entry, so `Module.NAME` and `Module.getConstants().NAME` both answer it on any kit (FastSim up to 2026.12.07 left them unset). An entry written for one constant wins over the object. A `getConstants` entry whose answer is not an object stops the run with the two shapes that work.
- The "mock rule … never matched" warning names the part that differed. When the app asked for the rule's own path before the rule was set (at launch, after a relaunch, or before the step that adds the mock), it says that instead of listing that request as one that went to the network. It also names a request with the rule's path and another method, a rule that includes a host (rules match the path and query only), and a request that fits the rule but went to the network after the rule was set.
- `status` and `case run --on ios` read the booted Simulators from the same `xcrun simctl` call. When `case run` finds none but this process saw one earlier, it names that Simulator and when it was seen ("has been shut down since"), so the two answers no longer contradict each other without explanation. When `simctl` fails, `status` says the state is not known instead of "none booted". Status lists each booted Simulator with its id.
- `case run --on fastsim:ios` (or `fastsim:android`, `ci`, `case_run`) with no bundle for that platform makes one in `.lynkeus/fastsim-<platform>` before the first host and says so (it answered "no bundle under .lynkeus" with a command to run yourself), and `fastsim start` makes a bundle folder that holds none yet the same way; its bundle folder is optional and it takes `--platform`. Bundles in any folder one level under `.lynkeus` are found (`.lynkeus/bundles/ios`), not only `fastsim*` ones, and `status` calls a FastSim target with no bundle yet ready, saying the first run makes it.
- A FastSim bundle is no longer bundled again for a change to a file it is not made from. An `import 'https://…'` inside a string (a WebView's HTML) no longer stops Lynkeus reading the bundle's inputs, and when the inputs cannot be read and dates decide, root files of tools no bundle reads (`jest.config.js`, `jest.setup.js`, `react-native.config.js`, a danger file, linter configs) do not count.
- `exclusive: true` runs a case alone across every `--on` target, not only among one target's jobs: a case that flips a global flag on FastSim iOS no longer races the same case on FastSim Android.
- The flaky ledger keeps failures of what a run stands on (the fixtures command ending or not answering, a host that stopped answering, no FastSim grant) out of a case's flakiness, and the summary lists those cases apart with the cause.
- `app.mock` and `lynkeus mock` refuse a route written as a full URL before anything runs, naming the path to write (a rule matches the path and query on any host, so the URL matched nothing).
- `why`'s near match ranks texts equally close by the testId holding the sought words, then controls over headers: "Security settings" points at the `Security` item, not the `Settings` header, and names its testId.
- On FastSim (and a headless host started per case) the app starts after the setup's first steps that need no app (fixtures, `exec`, `assert`, up to the first `app.` step, macro or `on:`), not beside them: an app that reads the backend as it starts (a feature flag, a session) read it before the setup changed it, and the case needed `app.relaunch`. A setup step that fails there fails the case as before, and the case's teardown steps that need no app still run if the host then never comes.
- A Lynkeus FastSim refusal names the organization and the credential used: your `lynkeus login` (bound to the organization you picked) or `LYNKEUS_CLOUD_KEY`/`LYNKEUS_REPORTS_KEY`, and when that key won over a sign-in for another organization, how to use the sign-in instead. With a service that lists them, it names your other organizations that have FastSim and says to run `lynkeus login` and pick one; admin@lynkeus.io is suggested only when none does.
- `on:` blocks may nest: a step inside runs where every condition around it holds (it failed with "a step must be one step"). `--dry-run` refuses an unknown `on:` condition and a broken block, in a case and in the macros it calls.
- `case impact` finds a translation key named under a namespace or key prefix the file binds: `useTranslation('screens.profile')`, `withTranslation('ns')` or `{ keyPrefix }` with `t('changePin')`, as well as `t('ns:key')`.
- An `optional: true` press whose target is not in the app's tree is skipped as absent within a second, saying so, even on a screen that keeps changing; only a target in the tree (moving or covered) gets the whole `timeoutMs`.
- `ci setup` and `status` count headless and FastSim passes kept in run folders under `.lynkeus/runs` (an `--on` run's target folders included), not only the flake ledgers' latest outcomes.
- `fastsim start` hands its host `cases.nativeMocks` and `cases.nativeViews` in its environment, as `case run` does, so a value read at import is in place. A FastSim read of a key `nativeMocks` sets is reported as `nativeMocks not in place …`, with the newer kit to install (2026.11.27 and older apply mocks after the first module ran).

- `smoke` no longer opens a route whose screen reads `route.params` with no default (`route.params.id`, `const { id } = route.params`, `'id' in route.params`), whatever its params type says. A route that threw a TypeError when opened without params is counted with those that need params and named with the error, not as a failure.
- `why` names an action that changed nothing first: when a swipe (checked on every run) or another action (checked when frames are kept) left the screen as it was, the next failure's reasons start with "the step before it changed nothing on screen (step N, …)", before any request error.
- A positive `app.see` passes on an element covered by a control the app lists, such as a transparent pressable over a card, and the case's warnings name what covers it. An element under a view the app does not list still does not count. The agent reports what covers a control (`coveredBy`), and failures and `why` name it: "covered by #card-overlay at 0,250 400×200".
- A scroll search stops after two swipes in a row that move nothing. A ticking text or a carousel turning by itself no longer keeps a screen that does not scroll searched up to 42 times.
- `app.press` takes `scroll`: `false` presses only what is in view, and `true` lets an `optional` press look down the page before it skips. Leaving it out keeps the scroll search a press already did.
- `cases.interruptions` are checked right after every `app.wait` ends, whether it waited for a route, a request or a time, except one the wait named.
- What a failure says it looked for has the step's `{{alias.path}}` and `{{env.*}}` filled, not the template.
- A flaky case that passed its last three runs in a row on that target is said to have been flaky ("ℹ … was flaky on ios … and passed the last 3 in a row"), across app source changes too.
- `case coverage`, and `case run` over every case, remove what `.lynkeus/seen` kept for cases that no longer exist.
- A passing case's new errors list a failed request on a host other than the app's backend (local, or `apiUrl`'s) only once two passes in a row met it, as "new third-party errors". `cases.ignoreErrorHosts` lists hosts never to report.
- `status` without FastSim installed says whether the signed-in organization has it, asked once a day and kept.
- The guides cover a unique value in a case (`{{random.letters}}`, and how a seed repeats it), switching users inside a case (relaunch or reset first), and what `os language` sets: an app's own stored language wins over it.
- `smoke` opens a screen inside a tab or stack that is not open yet through its parent navigator (`navigate(parent, { screen })`), from the route graph's nesting, and when the graph cannot place it, through each navigator route in turn, instead of failing "No mounted navigator has a screen named X".
- `smoke` reports a system alert or permission prompt a screen raises as that route's problem, naming what it asks for ("it asks for camera permission"), closes it before the next route (its deny button when listed, else a relaunch, which does not count toward the five), and leaves none in front at the end, so the next case run does not find the app inactive.
- A route that crashes the app when `smoke` opens it ("App disconnected mid-call") is counted with those that need params, "crashed when opened without params", and smoke starts the app again and goes on.
- After a render error `smoke` restarts the app (it only brought it to the front, so the unmounted screens stayed gone and every later route failed "Navigation container not found yet"), runs `cases.interruptions` and `crawl.login` as crawl does, and goes back to the route it started on. It stops early, with the reason and the routes it did not try, when the app comes back without its navigation or three routes in a row fail the same way.
- After every relaunch it makes, `crawl` runs the `cases.interruptions` on screen and then `crawl.login` when its first screen is up, so a lock screen or passcode shown on launch no longer reads as a press that signed out. A stop at a sign-in after a relaunch names that cause and both keys.
- An explicit `target:` that is the route on screen (or one a run, `screen` or `crawl` saw) is waited for as that route, though the route graph names it otherwise. `route:Name` always means the route.
- An action's frame (`--screenshots`, `evidence`) on a simulator or emulator waits up to a second for the app's screen to change, and a render that came before the tap no longer counts as the press's: quick taps on a keypad no longer leave every frame one digit behind. `evidence` lists an action whose frame still read as before the step. The agent's native press answers `commit`, the commit count at the tap.
- A wait for a route on a simulator or emulator lets the screen settle for 0.5 s instead of 0.7 s, and a screen that keeps rendering in place (a balance counting up) ends it once its elements stand still, instead of running to the 8 s cap. A swipe's settle stops the same way.
- `app.see` and `app.press` read `timeout` as `timeoutMs`; an `absent` check that spelled it so ran on the defaults (3 s, up to 12 s while the app was busy).
- `map show` and `map screens` count the screens a `crawl` stood on as read, instead of saying "never opened by a run".
- A device run warns about launch facts (`locale`, `seed`, …) it cannot apply only when its own flags asked for them; `launch` in the configuration is for hosts. `run.json` still lists them.
- A note that several targets give word for word (a library's warning) is said once for all of them, and `--brief` cuts a long note to its first clause.
- A scroll wait (`app.wait` with `scroll: true`) never swipes a pager (tabs swiped sideways) to reach a target. It scrolls the page strictly vertically, starts off carousels, prefers the match that is across the window, and says when the target is only on another page of the pager. A carousel is still swiped along its own row. A press right after a swipe, on a device, waits for the scroll to stop coasting. The agent marks elements inside a sideways container with `across`.
- A press on a device waits, up to a second, for a screen that is still committing to stop moving and measures its target again, so a control pushed down by content loading above it is pressed where it ends up. A control that still moves out from under the finger is named in the press's answer and in the failure of the step after it, with `app.idle` as the fix. The agent's `press` answer carries `moved`.
- `crawl` no longer presses switches, checkboxes or other toggles (role `switch`/`checkbox`/`radio`/`togglebutton`, a checked state, a row holding a native switch): what they change could stay changed on the device and break later cases. The summary lists them; `--toggles` or `crawl.toggles: true` presses each and flips it back right after. The agent marks such controls `toggle` in `screen`.
- A crawl press that opens an in-app browser (`SFSafariViewController`, a Custom Tab) or another view the app did not draw is recorded as leaving the app, never pressed again; the crawl relaunches the app to close it and goes on, instead of failing every later press under it.
- React Native's LogBox in front of the app is named, with the error it shows, in the step failure, the case diagnosis, `screen` and the crawl problem, instead of a bare `is under a view the app did not draw`.
- `why` reads only the current case's logs and each route's latest answer, explains unusable mocked bodies, names the closest text or control on screen, and says when a target scrolled out or a FastSim request never left.
- Two devices on one port no longer steal it from each other; screenshots, films and `os` commands follow the attached app's device, and replies reach the call that asked.
- Presses inside iOS sheets, fields with floating labels, Android modals and headless `zIndex`/`box-none` layers no longer miss or read `~covered`; iOS's Save Password prompt, Expo's dev-menu sheet and the "Refreshing..." banner no longer block cases.
- `nth`, `--in`, partial label matches (now warned), `app.nav` into nested navigators, `back` on open drawers, `wait { scroll: true }` under a tab bar and `smoke` on crashing routes behave as on a device.
- Headless: virtualized lists scroll, drawers can be driven, expo-localization follows the launch locale, `require.context` and `fetch` work, and the jest cache stays warm on any port.
- FastSim and films: crashes at load are reported at once, bundles are rebuilt when stale or missing the token, and Android and relaunched films play.
- Commands wait up to 60 s for a reloading app; concurrent sign-in renewals no longer log you out; `setup` follows a React Native CLI app's own scripts.
- `init`, `setup` and `headless init` show the package manager's error when an install fails (Yarn 2+ and pnpm print it on stdout), and when the project's minimum release age holds back a new Lynkeus they name the exception that package manager takes.
- `setup` hints are true and specific: with no device to boot it names the device argument and the config key (init writes no config) and lists the Simulators or AVDs; a failed build of an app with several schemes or flavors names them and the `build` key; an installed build of the project's own is opened before building.
- `status` no longer says headless cannot render an app after `case here --host` drew its screen; failed authoring runs leave it as not proven yet.
- A case that fails inside a macro names the macro's step that failed (`in app.login step 2/4 app.press #submit: …`).
- A case that fails under an Android permission prompt says so and how to grant it (`os permissions grant notifications`), instead of only that the app went to the background.
- The flaky warning compares runs only against the same config, headless entry and fixtures, so failures while a case was being written are not counted against it.
- The note about a second device's app on the same port says which app answered and that the other waits (not an error); an app refused for another token is named.
- `app.see` searching inside a bottom sheet or modal no longer scrolls up further than it scrolled down, which closed the sheet; a search that still closes it or leaves the screen stops, and the failure shows the screen as it was before the search.
- Request URLs recorded on a device no longer carry a trailing `/` and a doubled query (React Native's URL polyfill), and mock rules ignore a trailing slash, so a route copied from a device matches on headless; the "never matched" warning says how paths match.
- `case run --host-command … --jobs` honors a case's `targets:` and skips a case that leaves headless (or FastSim) out.
- `why` no longer blames a request that failed before the app reached the screen for a missing target; it calls it unrelated.
- A failure on a one-target run no longer suggests running that target alone, and `--brief` failures on device targets include the screen's first line.
- Evidence and the unchanged-frame warning no longer flag a press whose picture changed (a keypad drawing its dots) when the element tree did not.
- `crawl` does not learn edges from presses on a screen `cases.interruptions` handles (a lock-screen keypad), and `case new` starts from a project macro that begins on the case's start screen.
- "The app went to the background" names the Android window in front (a system permission dialog) and attaches a picture of the device.
- `setup` says when no process of the app runs after a launch that did not attach, instead of saying it was launched.
- `ci setup`'s time estimate counts only the cases whose targets include the CI target, and says how many it left out.
- A headless host started again for `app.relaunch` (one per case with `--host-command`) warns that the app came back with empty storage, and names `--keep-hosts`.
- `record` names a touch after the control the native hit test says it reached, so a press on an open sheet or modal is no longer recorded as the control under it. It takes a touch as a press unless the finger moved more than 10 points. It drafts a swipe of a target as `app.swipe`, and includes a press made just before `record start`. The way it drafts to the start screen leaves out navigations with no visible trigger.
- An `optional: true` press of a target that is there but moving (an auto-advancing carousel) waits for it to hold still, as a plain press does, and says so when it is skipped because it never did.
- `crawl` finds a change in place anywhere on the screen after a press (a balance emptied by an eye button), not only when every element kept its frame, and checks that pressing again makes the screen read as before. A press that also wrote is listed but not pressed again.
- A number under `text:` (and a target with `contains: true`) is text in `app.press` and `app.wait`, as in `app.see`: `{ text: "33", contains: true }` no longer fails as "No element matches {\"i\":33}". Only a bare number step (`app.press: 2`) is an index.
- `smoke` no longer calls screens clean under a view an earlier route left in front (a scanner, a sheet): when the controls the last route's front held are still there, it starts the app again and opens the route once more, and a screen whose controls are all covered by a view over the whole window is a problem that names what covers them. A front a relaunch does not take away is the app's own and is not relaunched for again.

## 0.7.6

### Breaking

- The biometrics, in-app-review, camera, image-picker, video, fast-image and vector-icons mocks are no longer headless defaults. Pass them from `lynkeus-headless/mocks` in `installDefaultMocks({ overrides })`, and list third-party SDK screens in `cases.nativeMocks`.

### Added

- `lynkeus fastsim start <bundle>` and `lynkeus fastsim stop` (`fastsim_start`, `fastsim_stop`) start a FastSim host and attach to it for exploring; `--kit` picks the install.
- `lynkeus case stop` (`case_stop`) stops a run; cancelling an MCP `case_run` stops it too, and a second run on the same app is refused.
- `mock`, `back` and `os language` are served over MCP by default.
- `headless` runs any React Native app without hand-written mocks: unknown native modules are answered empty and listed, and libraries' own jest mocks are used.
- `headless` works with React Native Testing Library 12 to 14 and provides `XMLHttpRequest`, the Expo config and Metro's script URL.
- A text input can be targeted by its placeholder; elements with several texts list them in `texts`.
- Each fixtures request carries the case id (`"case"`), and `--host-command` hosts are seeded per case (`<seed>:<case id>`).

### Changed

- The agent turns itself on on a FastSim host with no `enabled` to set; an explicit `enabled` still wins.
- `init` installs `lynkeus-agent` at the CLI's version with the project's package manager, adds `.env*.local` to `.gitignore`, and `.lynkeus/.gitignore` ignores everything but snapshots, funnels and lint files.
- `status` marks optional misses with `○`, lists where cases can run, and recommends a target for daily work and one for CI.
- The runner clears mock rules and holds before each case; text matching ignores letter case and follows `textTransform`.
- The route map finds navigators anywhere in the project; an empty map says why, and `ci --affected` runs every case when the map has no screen.
- `case run --jobs`/`--host-command` without `--ports` picks free ports.

### Fixed

- A crashed app is reported within 10 s instead of each case waiting out its timeout.
- Presses no longer get lost during transitions or wait on a control only the keyboard covers; frames wait for the step's commit.
- `why` opens with the failing step's error and links a missing element to a failed request.
- `adb reverse` covers emulators as well as phones; `call reset` without a registered `reset` fails clearly.

## 0.7.5

### Added

- `teardown` steps in a case run after its steps whatever the result; a failing teardown step is a warning.
- Launch facts: `case run --seed`, `--locale`, `--time-zone`, `--epoch` (or `launch.*` in the config, or `LYNKEUS_SEED`, `LYNKEUS_LOCALE`, `LYNKEUS_TIME_ZONE`, `LYNKEUS_EPOCH`), recorded in `run.json` as `launch`.
- `lynkeus clock --advance <ms>` (`app.clock: { advance }`) runs the timers that fall due; `clock --settle` (`app.clock: { settle: true }`) runs pending work without letting time pass.
- `lynkeus mock '<route>' --hold` and `mock --release` (`app.mock: { hold: true }` / `{ release: true }`) keep a loading state on screen.
- A run lists the native values the host could not answer (`nativeValues` in `run.json`) with a `cases.nativeMocks` snippet; `cases.nativeMocks` can set constants per platform or mark them `absent`.

### Fixed

- `on: has:<command>` reads the commands the app has now, not only those in its hello.
- `app.appstate background` and back on a Simulator or emulator takes about half a second instead of a minute.

## 0.7.4

### Added

- Cases run on FastSim even when `lynkeus` is not installed in the project (as with `npx -y lynkeus mcp`).
- `fastsim install` and `fastsim grant` send a random install id kept in `~/.config/lynkeus/machine-id`; it names an install, not a person.

### Changed

- With no key or sign-in, FastSim commands lead with `lynkeus login` and name `LYNKEUS_CLOUD_KEY` for CI.
- `lynkeus login` waits 15 minutes for the browser, and choosing Deny prints one plain line.
- With `--frames-on-change` and `--still`, `app.see` steps right after a step share its frame.

## 0.7.3

### Changed

- fastsim is now called Lynkeus FastSim in help, messages and docs; command, tool, path and environment variable names are unchanged.
- `lynkeus fastsim grant` at a terminal shows a summary; `--print` shows the token and `--json` always carries it. Refusals point to https://lynkeus.io/pricing.
- `lynkeus login` shows a new browser page and prints the account and organization signed in to.
- `app.wait` and `lynkeus wait` with `enabled` also wait until the target takes touches.

### Added

- A failed `app.see` or `app.wait` records `looked` in `cases.jsonl` (the screen at the failure, the scrolls made, the target's history).

## 0.7.2

### Added

- `lynkeus fastsim install` and `fastsim grant` open the browser sign-in themselves at a terminal; `fastsim install --no-browser` prints the address instead.

## 0.7.1

### Added

- `lynkeus login [--cloud <url>] [--no-browser]` and `lynkeus logout [--cloud <url>]` sign a member in with the browser instead of an API key; credentials live in `~/.config/lynkeus/credentials.json`.
- `lynkeus fastsim grant [--platform ios|android] [--variant <name>] [--cloud <url>]` prints the access token a FastSim host needs, for scripts.
- `fastsim install` verifies the release's signature before unpacking and refuses an unsigned one.

## 0.7.0

### Breaking

- Protocol version 2: the agent and the driver prove the project token to each other instead of sending it. Update `lynkeus-agent` and `lynkeus` together.
- An app started with no `token` keeps the agent off. Make sure Metro starts with `LYNKEUS_TOKEN` (`EXPO_PUBLIC_LYNKEUS_TOKEN` in Expo) and `lynkeus-agent/babel` is in `babel.config.js`; `allowUnauthenticated: true` is for isolated tests only.
- Report uploads require HTTPS outside loopback and no longer follow redirects. Point `LYNKEUS_REPORTS_URL` at the service's direct address.
- The headless network fence checks every redirect hop. Add the hosts a redirect lands on to `networkHosts`.

### Added

- `lynkeus fastsim install --platform ios|android [--variant]` (`fastsim_install`) installs Lynkeus FastSim, which runs the app without Xcode's simulator or an emulator, on an Apple Silicon Mac or Linux. It is enabled for specific organizations on request (admin@lynkeus.io); `LYNKEUS_FASTSIM_DIR` moves the install.
- `lynkeus relay [--cloud] [--backend] [--prefix] [--ttl]` lets an app off your machine reach a backend that listens only on loopback, through one outbound connection.
- `wait --anyOf` (repeatable) and `--enabled`; `app.wait: { anyOf: [...] }` takes strings or `{ testId }`/`{ text, nth }`.
- `lynkeus screenshot` works on hosts that draw the app themselves; `why` names requests still in flight when a command gave up.

### Changed

- Secrets are replaced with `…` in request logs, traces, console lines, events and store changes, by name and inside strings, URLs and tokens.
- Run files are read safely on upload; case ids and funnel names can no longer name a path outside the run folder.
- Large runs upload in parts under the service's size limit.

### Fixed

- Request waits tolerate a trailing slash; `swipe` keeps the finger inside its target; optional presses skip a sheet that went away.
- On Android, `type` reaches controlled inputs and `clear` empties the whole field.
- A driver call waits for a reloading app to reattach, and a request resent on reconnect runs once.

## 0.6.0

### Added

- `exclusive: true` in a case's frontmatter runs it alone under `case run --jobs`.
- `case run` writes `progress.ndjson`, keeps a status line in a terminal (`--progress json|none`), and `lynkeus case status [dir]` (`case_status`) reads where a run is.
- `case run --keep-hosts` with `--host-command` keeps one host per job, restarted when it dies or passes `--host-heap` percent; `--host-timeout` sets how long it may take to attach.
- Steps carry the numbered section they are in (`heading`, from `# 3 A wrong PIN` comments).
- Android phones on USB work as emulators do.
- Over MCP, `case_run` takes `video`, `traces`, `jobs`, `ports`, `host_command` and `in_order`.

### Changed

- With `--push`, the report is created when the run starts and fills case by case.
- A request a mock answered is marked `(mocked)` in requests, traces and evidence, and backend rules ignore it.
- `lynkeus ci` keeps hosts per job, reads the first port from `LYNKEUS_PORT` or `port`, and `--keep-up` leaves the backend up.
- `lynkeus mock --lost` refuses `--status`, `--body` and `--delay`.

### Fixed

- The headless host no longer runs out of memory in long suites; `call memory` reports `heapLimitMb`.
- `case run --host` restarts a host that died, and the case that lost it says how.
- On a device, `app.mock` with `lost: true` sends the request and loses only the answer.
- `--video` keeps the film of a host on another machine; non-JSON bodies throw the app's own `SyntaxError` headless.

## 0.5.1

### Added

- `lynkeus case here <id>` (`case_here`, `--host`) drafts a passing case from the screen the app shows now.
- `init` and `headless init` end with the way to a first green case with no native build.

### Fixed

- `on: device` blocks continue after the app goes to the background; `app.nav` right after a launch waits for navigation to mount.
- `type` waits for a moving field; Android closes the keyboard for real and hides elements outside the window.
- The headless render-loop guard counts per component; emulator launches no longer fail on `SYS_KEYS`.
- The headless entry starts without a local backend; route-graph commands build the graph the first time.

## 0.5.0

### Added

- `lynkeus ci` brings up the backend (`ci.backend.up`, `ci.backend.ready`), starts hosts (`ci.hosts.command`), runs and pushes (`ci.push`); `--affected` and `--dry-run`.
- `lynkeus case new <id> --to <Route> [--from <Route>] [--write]` drafts a case; `cases.start` names where drafts begin.
- `lynkeus case coverage [--seen]` and `case impact --base <ref> [--files]` show which screens cases touch and which cases a branch reaches.
- The fixtures protocol is a written contract (docs/FIXTURES.md); `lynkeus fixtures describe` and `fixtures check` inspect a project's server.
- `os biometrics --available FaceID|TouchID|none` and `os appstate` work on Simulators and emulators.
- `case run --screenshots --still <ms>` retakes a frame until the screen stops moving; `wait --since <seq>` counts a screen already left.
- Runs with `--out` keep console lines and uncaught errors per step (`RunStep.logs`), request headers and bodies with secrets masked, and analytics events.
- Analytics and error SDK calls are recorded on devices and the headless host for many common services, each labeled with its destination.
- `cases.appEvents.provider`, `cases.serverEvents` and `case run --no-app-events` control event sources.
- `report.afterPush: "delete"` and `lynkeus report prune <dir> [--older 7d] [--dry-run]` clean up run folders; `run.json` records `git.remote`, `git.pushed`, `git.localBranch` and `git.changed`.
- Cases take `why`, `given` and `ticket` frontmatter; `case run <dir>` runs a folder, subfolders included.

### Changed

- Over MCP, a non-zero exit is an error and unknown tool arguments are refused; `case coverage`, `case impact`, `case new` and `fixtures` are served to every client.
- Simulator and emulator frames are kept as AVIF (`--frames png` keeps them exact); pushes send one archive per case.
- `headless start` sets `LYNKEUS_HEADLESS=1`, keeps a jest cache per `apiEnv` value, and stops with its command.
- Backend traces leave database spans out.

### Fixed

- The CLI says why no app attached (another token, Node too old, a second React copy).
- Requests are kept after `app.refresh`; a fixtures command that keeps failing fails the next cases at once.

## 0.4.0

### Added

- `lynkeus mcp` serves `init`, `status`, `case init`, `case run`, `headless init` and `headless_doctor`, so a project can be set up and tested over MCP.
- `lynkeus init` writes a random project token to `.lynkeus/token` and installs `lynkeus-agent`; `LYNKEUS_TOKEN` still wins.
- `lynkeus headless init` installs jest, Testing Library and `lynkeus-headless`; Expo Router apps run headless.
- `case run --video-scale <n>` and `--settle <ms>`; `apiUrl` in the config gives the host its backend.
- `LYNKEUS_REPORTS_URL` defaults to `https://lynkeus.io`.

### Changed

- `case run --screenshots` waits 150 ms of still screen before a frame (was 700 ms); `--settle 700` gives the old behavior.

### Fixed

- `lynkeus mcp` exits when its client disconnects; a failed `app.see` honors its own `timeoutMs`; icon images render headless.

## 0.3.0

### Breaking

- A token the app passes that arrives empty keeps the agent off. Add `lynkeus-agent/babel` to `babel.config.js` (`lynkeus init` does).
- `lynkeus lint --baseline` matches findings by rule and target, not message. Save the baseline again.

### Added

- `lynkeus lint` checks text contrast against WCAG 2 AA (`lint.contrast`, `--no-contrast`).
- `on:` takes `has:<command>` and `!`; `wait` and `see` take `route:<name>`; a quoted target is always a text.
- Steps take `testId` in place of `target`, `app.press` takes `{ text }`, and `app.type` takes `timeoutMs`.
- `case run --out <dir>` writes `run.json` and `cases.jsonl`; `lynkeus-protocol` exports the run types and `RUN_SCHEMA`.
- Fixtures servers are asked `lynkeus.describe` before the first case; steps a host cannot do are `unsupported`.

### Changed

- `init` mounts the agent from the app's entry, Expo Router included; `app.see` and `app.press` scroll to their targets on devices.
- Store changes in traces mask secrets; importing `lynkeus-agent` no longer evaluates the client.

### Fixed

- Android finds its device through `adb`, places elements where their views are, and stops reading every control as covered.
- Input values come from the native field; `qa.observe` works with Redux.

## 0.2.0

### Breaking

- The token variable is `LYNKEUS_TOKEN`, and `lynkeus headless start` refuses to run without it.

### Added

- New commands: `see`, `hello`, `screen --tree`, `snapshot`, `flake`, `why`, `record`, `lint --save`/`--baseline`.
- `lynkeus.config.json` holds `entry`, `apiEnv`, `port`, `device`, `app`, `attachTimeout`, `lintBaseline`; global flags `--root`, `--device`, `--app`, `--launch`, `--attach-timeout`, `--json`.
- `case run` runs markdown cases with fixtures, `assert` and `cases.macros`; `case init` writes an example.
- Scoped targets (`--in`, `--nth`), `wait --scroll`, `type --submit`; `events`, `events diff`, `funnel check` and `funnel report`.
- `map ci` writes a workflow that comments the screens a pull request reaches.

### Changed

- Commands regrouped under `lynkeus map …`, `lynkeus os …` and `lynkeus headless start|init|doctor`; old spellings stay as aliases.
- `screen` lists only what is presented (`--all`, `--frames`, `--verbose` show more); `lynkeus mcp` serves nine core tools, `--full` all of them.
- Commands attach in about 100 ms; `map check` and `map impact` follow imports through barrels.

## 0.1.2

- Monorepo: `lynkeus-agent`, `lynkeus`, `lynkeus-client`, `lynkeus-protocol`.
- `lynkeus`: screen graph extraction, `plan`, `smoke`, `crawl`, flow runner with `--var`, MCP server.
- A covered element still matches when nothing reachable does.

## 0.1.0

First release.

- `Lynkeus` component and `qa.register` for app commands (`reset`, `busy`, anything else).
- Screen snapshot from the fiber tree, native touch and key synthesis on iOS and Android, long press and swipes.
- `waitFor`, `idle`, `navigate`/`back` through a navigation adapter, deep links and a request log.
- Protocol v1 with an optional token handshake and `batch`; Node client package `lynkeus-client`.
