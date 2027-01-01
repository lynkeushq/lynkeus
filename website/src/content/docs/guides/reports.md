---
title: Reports
description: Keep a run as a directory with screenshots and video, and push it to the hosted service as a report your team can open.
---

A terminal summary is enough while you write a test. A team needs more: what each step looked like, which step failed and why, and a link to send. A **report** is one run of your cases kept in that form.

There are two parts. The open-source CLI writes a run to a directory on your machine. The hosted service at [lynkeus.io](https://lynkeus.io) turns that directory into a page anyone with the link can open. The first part works on its own. The second is an optional hosted service; see the plans at https://lynkeus.io/pricing.

## Before you start

- You have cases that run. See [Writing cases](/guides/writing-cases/).
- For screenshots: a host that can take them. A simulator or an emulator can. The headless host renders nothing to capture.
- For the hosted report: an API key from lynkeus.io.

## Step 1: Write the run to a directory

```bash
npx lynkeus case run --out run --screenshots
```

`--out <dir>` writes the run as a directory. `--screenshots` adds a frame of the screen after every app step. Both `--screenshots` and `--video` need `--out`, since that is where they keep what they take.

You should see the usual output in the terminal, and afterward this on disk:

```text
run/
  run.json          when it started and ended, what the app ran on, the totals
  cases.jsonl       one line per attempt of a case, in the order they ran
  progress.ndjson   where the run was, event by event (see below)
  login/            one folder per case
    01-app-press-next-button.avif
    01-app-press-next-button.json
    video.mp4       with --video, where the host films
    …
  login.2/          the second attempt, when the case was retried
```

Each screenshot has a `.json` file beside it with the screen's structure at that moment. The frames are AVIF by default and PNG with `--frames png`.

A run with `--out` keeps a picture of the screen at each step that fails, `--screenshots` or not, taken before the teardown changes the screen. The headless host draws no screen, so a failed step there says so instead.

Add `--video` to film each case, where the host can film. Each step then records the second of the video at which it began. `--video-fps <n>` sets the frame rate (30 by default), and `--video-scale <n>` the pixels per point where the host lets you choose.

Add `--video-touches` as well to keep where each step tapped or swiped. The hosted report marks those points over the film while it plays. They are not drawn into the video file.

Lynkeus FastSim films by the app's clock, which jumps ahead while the app waits. With `ffmpeg` installed, the stretches where nothing moves are cut from its films, so a film can be shorter than its case. The time shown for each step is the time it really took.

:::note
`--video` films a case where the host can: a host that offers a `record` command, which it names in `hello` (`lynkeus hello` lists it), an iOS Simulator (`xcrun simctl io recordVideo`), or an Android emulator or phone (`adb shell screenrecord`). The built-in headless host draws nothing, so a run there has no video. The flag is not an error there: the case runs and is not filmed.
:::

## Step 2: Read the run directory

You do not need the hosted service to use a run. The directory is a documented format that a script or a dashboard of your own can read.

`run.json` is the manifest:

```json title="run/run.json"
{
  "schema": 1,
  "startedAt": "2026-10-12T09:14:03.120Z",
  "git": { "commit": "4f2a9c1", "branch": "feature/checkout" },
  "finishedAt": "2026-10-12T09:16:41.007Z",
  "platform": "ios",
  "native": true,
  "launch": { "seed": "1", "timeZone": "Europe/Madrid", "epoch": "2026-03-01T09:00:00.000Z" },
  "totals": { "cases": 12, "passed": 11, "failed": 1, "unsupported": 0, "retried": 2 }
}
```

`target` says where the app ran: `ios` (a Simulator), `android` (an emulator or phone), `fastsim-ios`, `fastsim-android` or `headless`. A report shows it, and the hosted service compares runs, ranks flaky cases and lists a case's history per target, so a case that fails on FastSim and passes on a Simulator is not taken for a regression or a flake. `native` says whether the app ran on a device or simulator (`true`) or was hosted without one. `git` is present when the run was made from a git checkout. `launch` is present when the run pinned a seed, locale, time zone or epoch (see [Launch facts](/reference/cli/#launch-facts)); `launch.unsupported` lists the ones the host could not apply. `totals` counts each case by its last attempt.

Each line of `cases.jsonl` is one attempt of one case. It carries the case's `id`, `title`, `description` and `file`, the `attempt` (1, or 2 for the second chance), the `result`, when it started, how long it took, and its `steps`.

Each step says:

| Field | Meaning |
|---|---|
| `step` | The step as text |
| `section` | `setup` or `steps` |
| `heading` | The numbered section of the case the step is in, such as `3 A wrong PIN`. A step of `setup`, or one before the first numbered comment, has none. See [Sections](/reference/case-format/#sections). |
| `status` | `passed`, `failed`, `skipped` or `unsupported` |
| `ms` | How long it took |
| `phases` | Where that time went, in ms, for the phases it spent time in: `marks` (where the trace and requests stood before it acted), `target` (waiting for its target to be listed, clear and enabled, a scroll to it included), `action` (the command itself, with the agent's wait for the target to hold still), `settle` (the app going quiet after it), `wait` (an `app.wait`, or the route a nav leads to), `look` (an `app.see`), `events` (reading the app's analytics) and `relaunch` (an `app.relaunch`, until the app is back). A macro's steps add up under the step that runs it. `other` is what is left of `ms`, the runner's own work between them (reading the screen, the trace, a frame), so the phases add up to `ms`. The run's console writes them out after a step that took 500 ms or more, and the report shows them on hover over a step's time (written beside it from 500 ms). |
| `error` | Why it failed, when it did |
| `events` | The analytics events the app sent while it ran |
| `screenshot` | The frame after it, relative to the run directory. A failed step has one even without `--screenshots`, where the host can take it |
| `noShot` | On a step that should have a frame and has none, why: a failed step (such as `the headless host draws no screen`), or any step of a run with `--screenshots` the host left without one. The run warns `no frame at step(s) …` and `evidence` lists it |
| `videoS` | The second of the video at which it began |
| `backend` | What the backend did for it, with `--traces` |
| `requests` | The requests the app sent while it ran, with their headers and bodies. A request that one of the case's mocks answered carries `mocked: true`. |
| `logs` | What the app printed while it ran |
| `looked` | On a failed `app.see` or `app.wait` for a target: `listing`, every element of the screen at the failure as `lynkeus screen --all` lists them (off the window, hidden with its reason, covered; the first 150); `scrolls`, the first 20 scrolls the step made (`direction`, `atMs` into the step, whether the content `moved`, and the first and last element of the listing `before` and `after`) with `scrollsTotal`; and `target`, whether it was ever in the tree (`found`), its `last` state and how its state `seen` changed (`not in the tree`, `on screen`, `below the window`, `covered`, `inert`, `hidden (<reason>)`) |

A failed `see` says in its error whether the target was in the tree at all, for example `(found, below the window, after 2 scrolls)` or `(never in the tree, after 2 scrolls)`. A failed attempt also keeps its `evidence` (the screen at the failure, the last requests, and why) and a `diagnosis`. A request that a mock answered reads `(mocked)` in the evidence, and the diagnosis never blames the backend for it.

The TypeScript types are `RunManifest`, `RunCase`, `RunStep` and `RunEvent` in the `lynkeus-protocol` package, with the schema number in `RUN_SCHEMA`. Fields are only ever added. A change to what an existing field means raises the schema number, and a reader should refuse a schema it does not know.

:::note
`run.json` is written when the run starts and again when it ends. A run that was cut short has no `finishedAt` and no `totals`.
:::

`progress.ndjson` is not part of the schema. It is one JSON event per line, written while the run goes on, and `lynkeus case status <dir>` reads it. See [Watch a long run](#watch-a-long-run).

## Open the run as a page, offline

Every run written with `--out` ends with a page beside it, `report.html`:

```text
run kept in /path/to/app/run
report: /path/to/app/run/report.html (open it in a browser, offline)
```

Open it in any browser, with no network and no account. It shows each case by its last attempt, and earlier attempts are named. You see its steps under their sections with the frame after each step, and why a failed case failed. With `--video`, the film plays from any step at the press of a button. Each step lists the requests it sent, with their bodies, and its events, logs and backend spans. The frames and the film stay as files in the folder, so share the folder, for example as a CI artifact or a zip.

To write the page again, or to write it for a run made by an older version:

```bash
npx lynkeus report html run
npx lynkeus report html run --embed
```

`--embed` puts the frames inside the page exactly as stored (AVIF or PNG, never re-encoded) and leaves the film as a file beside it, so send the folder if you want the film. `--embed-film` inlines the film too, which makes the page much larger. The command prints the size and warns above 10 MB. Over MCP the tool is `report_html`.

## Step 3: Set up reports and give Lynkeus a key

```bash
npx lynkeus reports setup
```

It writes `report` in `lynkeus.config.json`, makes an empty key file, `.lynkeus/reports.env`, that git ignores, and says what is left for you:

1. Sign in at [lynkeus.io](https://lynkeus.io/#keys) with Google or GitHub. You get an organization of your own, or join the one that invited you.
2. Under **API keys**, create a key (an owner of the organization does). It is shown once.
3. Paste it after `LYNKEUS_REPORTS_KEY=` in `.lynkeus/reports.env` and save.

`LYNKEUS_REPORTS_KEY` in the environment wins over the file, which is how CI gets it from its secrets. The CLI talks to `https://lynkeus.io` unless `LYNKEUS_REPORTS_URL` names another service.

`npx lynkeus status` then says whether the key works, and why reports would not work: no key, a key the service refuses, or the organization's plan not taking another project. It never prints the key.

### What `report` sets

```json title="lynkeus.config.json"
{
  "report": { "project": "shop", "push": { "caseRun": false, "evidence": true, "ci": true } }
}
```

`project` is the project the runs are filed under (the app folder's name without it). `push` says which runs upload by themselves: `case run`, `evidence` and `lynkeus ci`. `reports setup` turns on `evidence` and `ci` and leaves `case run` off, since writing a case runs it many times and you rarely want those runs uploaded. `--push-on case-run,evidence,ci` (or `none`) chooses, and `--project` names the project. For one run, `--push` uploads and `--no-push` does not.

### With an AI agent

An agent connected over MCP does the same with the `reports` tool: `setup`, then `list`, `history`, `flaky` and `push`. The key never passes through it: no argument takes it, nothing prints it, and the server's instructions tell the agent not to open the key file. You paste the key yourself.

## Step 4: Push the run

A run that `report.push` covers uploads on its own. For any other, add `--push`:

```bash
npx lynkeus case run --out run --screenshots --push
```

A case run that uploads by itself and was given no `--out` keeps its folder under `.lynkeus/runs/push/`.

The report is made when the run starts and fills case by case, so its address works from the first case. It is printed as soon as the run has it:

```text
report: https://lynkeus.io/r/… (it fills as the cases run)
```

If the service cannot make the report ahead (a reports service older than this CLI), or a send fails along the way, the whole run is uploaded when it ends, as before. You should see the report's address again at the end of the summary:

```text
11/12 passed · report: https://lynkeus.io/r/…
newly failing (1): checkout-declined-card
```

The lines after it compare this run to the one before it: `newly failing (n): …` and `fixed since the run before (n): …`. They appear only when there is something to say. A case counts as fixed only when this run ran it and it passed. One that failed before and was left out of this run (a run of a few files, or one its budget stopped) is listed apart as `failed the run before, not run in this one (n): …`.

A run you already have on disk goes up with `report push`:

```bash
npx lynkeus report push run --project myapp
```

`--project <name>` is the project the run is filed under. It defaults to `report.project`, then to the name of the app's folder.

The upload is strict about where it goes and what it reads. The service address must be HTTPS (a loopback address is allowed for a service on your own machine) and carry no credentials, and no redirect is followed, so your key only ever goes to the address you set. A symlink in the run folder, or a hard link to a file outside it, is refused instead of its target being sent.

An upload never decides how the run went. Without a usable key the run says so before it starts and runs all the same. Whether the key was missing or the upload failed, the results and the exit code are the cases' own, the count line ends with `⚠ report not uploaded`, and a line says why and how to try again:

```text
11/12 passed · ⚠ report not uploaded
⚠ the report was not uploaded: creating the run: the service refused the key (revoked or mistyped). The results above stand; retry with `lynkeus report push /path/to/run`
```

A file the service does not take (a kind or size it refuses) is left out and named; the rest of the run goes up. Pushing a folder again (after an upload that stopped halfway, or one `evidence` already pushed) goes on with the same report instead of making another one.

After a push the output ends with a line such as `run folder: 48 MB on disk` and the `report prune` command that frees old ones. What happens to the run folder afterward is up to `report.afterPush` in `lynkeus.config.json`: `"keep"` (the default) leaves it, `"delete"` removes it once the service took every file. `npx lynkeus report prune <dir> --older 7d` deletes old run folders either way.

## What the hosted report shows

- Each case, with its steps and how each one ended.
- The screenshot after each step, and the video in step with the steps where one was recorded. Since 0.5.0 a host that can (Lynkeus FastSim) writes the screenshots as AVIF, about a fifth of a PNG's size; a simulator's or an emulator's PNG is encoded to AVIF by the CLI, about 4 % of its bytes; `--frames png` keeps PNG, for frames you compare pixel for pixel.
- What the case is about: its `description`, `why`, `given`, `ticket` and `expected`.
- The analytics events each step sent, with the service they went to (over 40 services: Mixpanel, Amplitude, Segment, PostHog, RudderStack, Firebase and Google Analytics, Meta, TikTok, AppsFlyer, Adjust, Branch, Braze, Iterable, Customer.io, MoEngage, OneSignal, Intercom, Sentry, Datadog, New Relic, Bugsnag, Embrace, Instabug, FullStory, LogRocket, Smartlook, Hotjar, Heap, Pendo, mParticle, Statsig, LaunchDarkly and others). See [Analytics events](/guides/analytics-events/).
- The requests each step sent, with their headers and bodies, and what came back. Secrets in them (passwords, codes, tokens, card numbers, `Authorization` and cookies) are replaced by `…`, and a body is cut at 16,000 characters. Since 0.5.0, for any run made with `--out`.
- Why a failed case failed, with only the nearby requests that got a server error or no answer. A request that one of the case's own mocks answered is marked `(mocked)` and is never blamed on the backend.
- The steps of a long case grouped by its numbered sections (`# 3 A wrong PIN`), the way the case is written.
- What the backend did for each step, when the run used `--traces`: each request with what the app sent and got back, and the jobs and calls out it set off. Database queries are never kept or shown, since their statements name your tables. See [Backend traces](/guides/backend-traces/).
- The events your backend sent to its own analytics, marked BACKEND, when `cases.serverEvents` names a fixture that reads them. See [Configuration](/reference/configuration/#casesserverevents).
- The branch and commit the run was made from, linked to the repository; what commit the project's run before was on, with a link to compare the two; and the files the run had with changes no commit has.

### What is new in a case

A report compares each case with its last ten passes on the same project and target, and the **Notices** tab lists only what is new:

- it failed and passed before;
- an analytics event it used to send is missing, or a new one appeared;
- it met an error it did not have;
- it takes more than twice as long as it did. Each run is first set to the pace its cases share, so a busy machine does not count; that takes three cases in the run and three earlier passes;
- its screen changed: a button is gone, a fixed text says something else, a control has another size or place. You see both screens with the change boxed.

The passes that count are those of the same branch and of code the run already has: the main branch and the pull requests merged into it. A run of someone else's open pull request does not count, nor does one with uncommitted changes (unless this run has some too, on the same branch). On a branch, what the main branch already changed is not news either. To know this, a run sends the hashes of its last 300 commits and the numbers of the pull requests they merged, never their messages; in CI, check out the history (`fetch-depth: 0`). Runs from a CLI that does not send them are compared with their own branch and with `main` or `master`.

A change seen in one run alone goes under **Unconfirmed**, and becomes a notice when the next run shows it too. What comes and goes by itself is not news: a carousel on another slide, banners that take turns, rows named after their data. Something missing from a screen the run saw only once may still have been loading, so it waits for the next run. Answer a notice with **This is expected** (it becomes the reference) or **We know** (with a reason or a ticket): it holds for that one thing in that case, for your whole team, until it changes again. A screen change is said once, however many cases go through that screen, and its answer holds for all of them.

Screens are compared by their elements, not by their pixels, so another balance, name or date is not a change. A color, an icon or a shadow is not seen. It needs runs made with `--screenshots` (`evidence` does so): three of them, since two earlier passes have to agree before a third can differ. The CLI then sends `screens.json`, with the visible texts, `testID`s and frames of each passing case. What a field holds is left out, and so is anything that was moving.

### Finding your way in a report

- The cases list puts first what failed, then what passed with something new. Fold it to a rail of icons with its button or `[`.
- On the left, a case screen by screen, and tabs for its events, its notices and what the case says about itself. On the right, the chosen step: its requests, events and logs.
- The search box filters steps, events, properties and services as you type; `/` focuses it. The step's events have a search of their own.
- A step's events are in the order they were sent. A pill per service shows or hides its events, and the SDK calls (`setAttribute`, `identify`, `updateUser`…) are folded where they happened.
- **Events map** lays out which service heard what in each step, a row per step and a column per service: a step that should have told a service something and did not shows as a gap.
- **Copy for my agent** puts in the clipboard what happened in the case, what is new and how to read the rest over the service's MCP server, to paste into the AI agent you use. That server tells an agent the same notices, and whether a failure is already known.

The report's address contains a token of its own that cannot be guessed. Anyone with the link can open it.

## List reports from the terminal

```bash
npx lynkeus report list                              # the organization's latest reports
npx lynkeus report history checkout-declined-card    # how one case came out, run by run
npx lynkeus report flakes --project myapp            # cases that do not always pass at the first try
```

`report list` prints one line per run (and under it, the passing cases whose [events stopped being sent](/guides/analytics-events/#when-an-event-stops-being-sent) or met new errors): when it started, its project and target, how many cases passed, and the report's address. `--limit <n>` sets how many (20 by default, at most 100), and `--project <name>` lists one project's.

`report history` and `report flakes` are explained in [Flaky tests](/guides/flaky-tests/).

### Trends, in numbers

The service also answers trends over your runs, computed from what each run already sent: how many cases passed at the first try per day or per run, how long each case takes (p50 and p95, and how that moved), how many cases were flaky each week, and which passing cases stopped sending analytics events or met new errors and in which commit. `lynkeus cloud` asks for them with the project's key, so an agent that uses Lynkeus's MCP needs nothing else:

```bash
npx lynkeus cloud                                                  # what the service offers, with each tool's arguments
npx lynkeus cloud pass_rate_trend --args '{"by":"run","target":"ios"}'
npx lynkeus cloud case_durations --args '{"branch":"main"}'
npx lynkeus cloud usage
```

Each tool takes `project` (this one by default; `"project": ""` for the whole organization), `target`, `branch` and how far back (`days`, `runs`). Answers are one line of JSON. A tool the service adds shows up in the list with no new CLI. Over MCP it is the `cloud` tool.

## Watch a long run

A suite of hundreds of cases takes a while. While it goes on, `case run` says where it is:

- In a terminal, a status line stays under the output: cases done and failed, the time spent and left, and what each job is running and in which section.
- `progress.ndjson`, in the `--out` directory (or `.lynkeus/last-run.progress.ndjson` without one), gets an event when a case starts and ends and when each step starts and ends.
- `--progress json` prints the same events on stdout, for a program. The summary then goes to stderr. `--progress none` leaves the status line out.

From another terminal, or after the run:

```bash
npx lynkeus case status run
```

```text
running: 41 of 120 cases done (✅ 40, ❌ 1), started 22 min ago; about 14 min left (from past runs)
  job 1: login-wrong-pin on port 8123, 8s in — §3 A wrong PIN · step 7/12: app.see text: Wrong PIN
  job 2: gift-send on port 8124, 3s in — setup · step 1/9: create_user as: u
failed: checkout-declined-card
progress: run/progress.ndjson
```

The time left comes from how long each case took when it last passed, else from the cases this run has finished. A run whose process is gone without finishing says `stopped`. Without a directory, `case status` reads the last run of the project. `--json` gives the same as an object.

## Plans and retention

How long runs are kept, and which files a plan keeps, depends on your organization's plan; see the plans at https://lynkeus.io/pricing. A scheduled job deletes the runs older than the plan keeps, with their files. A file the plan does not keep is refused at upload; the rest of the run is kept, and the command says which files were left out:

```text
report: https://lynkeus.io/r/… (not kept on this plan: login/video.mp4)
```

`npx lynkeus report plan` shows the organization's plan.

## How it works

`report push` sends the run in four stages: it creates the run from `run.json`, sends `cases.jsonl`, uploads every screenshot and video the cases name, and marks the run finished. A run with screenshots also sends `screens.json`, described above. The service answers the last stage with the report's address and the comparison to the previous run. With `case run --push`, the first stage happens when the run starts, and each case is sent as it ends.

The run directory is the only thing the service reads. It does not connect to your app, your simulator or your backend.

## Common problems

**`--screenshots and --video keep what they take in the run directory: add --out <dir>`.** Add `--out`.

**`--push uploads the run directory: add --out <dir>`.** Same cause.

**`set LYNKEUS_REPORTS_KEY to an API key of your organization …, or run `lynkeus reports setup` for a key file`.** No key in the environment and no key file. Run `reports setup`, or export the variable.

**`no reports key: … the person pastes one after LYNKEUS_REPORTS_KEY= in …`.** The key file is there and still empty.

**`the service refused the key (revoked or mistyped)`.** Make a new key under API keys and paste it over the old one.

**``run: no cases.jsonl; pass the directory `case run --out` wrote``.** `report push` was given a directory that is not a run.

**The run has no screenshots.** The host takes none. The headless host renders nothing to capture; use a simulator or an emulator for runs that need pictures.

**The run has no video.** A case is filmed by a host that offers a `record` command (run `npx lynkeus hello` and look for `record` among its `commands`), as Lynkeus FastSim does. On a Simulator it is filmed with `xcrun simctl io recordVideo`. On an emulator or Android phone it is filmed with `adb shell screenrecord`, in segments of up to 3 minutes (its limit) joined with `ffmpeg` when it is installed. The built-in headless host draws nothing, so a run there keeps no video. The case does not fail because of it, and the run ends with a warning that `--video` kept no film. A host on another machine films there, and the CLI reads the film from it at the end of each case.

**`no film: the file is empty: the recorder never finished it`** (or **`has no index (moov)`**). A recorder ran but left nothing a player can open. Lynkeus checks every film before it keeps it: the file must have its index and a length. A film that fails the check is deleted, along with what the recorder left beside it (`video.mp4.sb-…`). The case's warnings say why, the run ends with `⚠ --video: N of M case(s) have no film that plays`, and `evidence` answers `⚠ film missing for …` and fails. A FastSim host started again for an `app.relaunch` finishes the film so far before it stops, and the new host starts filming again. When that happens after the first step, the film before the relaunch is kept as `video.1.mp4`, and the case says at which step `video.mp4` begins.

## Next steps

- [Running on CI](/guides/ci/): push a report from every pull request.
- [Flaky tests](/guides/flaky-tests/): read the history of a case.
- [Backend traces](/guides/backend-traces/): add the backend's side to each step.
- [Security](/security/): what the hosted service keeps.
