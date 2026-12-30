---
title: Running on CI
description: What a CI job needs to run Lynkeus cases, which host to choose, and how to push a report from every pull request.
---

Tests earn their keep when they run on every change without anyone asking. This guide explains what a CI job needs in order to run your cases, how to choose where the app runs, and how to leave a report on each pull request.

Lynkeus does not ship a ready-made action for running cases. A job runs the same commands you run locally. `lynkeus ci` runs the whole suite the way a job does, bringing your backend and several hosts up around it: it is covered after the plain workflow. `lynkeus ci setup` can write that job for you on GitHub Actions; `map ci`, covered at the end, writes one that needs no app at all.

## Let `ci setup` write the workflow

```bash
npx lynkeus ci setup
```

It looks at the repository and answers a plan without writing anything: the CI it found, the package manager, what each pull request would run and on which targets, the runner, about how long it takes (from each case's last local run that passed on that CI target, leaving out runs that kept frames or film, and it says which dates those were; a case that never passed there, or passed only on a device, is left out of the estimate and counted apart; a case whose `targets:` names no CI target, such as one for devices only, is not counted and is reported separately), whether the app needs a backend, and the secrets the job reads, each with the command that sets it. With `gh` signed in, the secrets already set are marked. No value is asked for, read or printed.

When most of a target's cases have run there on this machine and fewer than half passed, the plan starts with a warning (`⚠ only 1 of 18 cases have passed on headless on this machine`): as they stand, the job would fail the others, so run them there first. When `cases.targets` names only targets a CI job cannot start (`ios`, `android`), the plan says each pull request would run nothing, and `--write` writes no workflow.

When the plan is right, `npx lynkeus ci setup --write` writes `.github/workflows/lynkeus.yml` at the top of the repository (an app in a folder of it runs there). On each pull request the job runs `lynkeus ci --affected`, keeps the run as an artifact and posts one comment, which later pushes update. The comment says first what broke and which change caused it: for a changed text or testID, the key and file; then what the case expected against what was on screen, its steps marked ✓ and ✗, whether the new text was intended and what to do either way, and the command to reproduce it. Several failures are grouped by cause, events or errors that changed on passing cases are listed, and one line says how many cases ran and how to get the run. A target that draws adds the screen at the failure when the runs are pushed (`report.push.ci`), and with a film a GIF of the seconds before it (FastSim lanes are filmed when the run is pushed; whether films and GIFs are kept depends on your organization's plan). Headless draws no screen, so the comment shows the screen read as text instead. With `ci setup --base-frames` the workflow also runs every case on pushes to the default branch and keeps their frames, and a failure is shown beside how the same step looked there (one more job per merge). The job installs with your package manager (a pnpm project with no `packageManager` gets the pnpm that installed it, as corepack's latest major can refuse its lockfile) and runs your `lynkeus` dependency when you have one, else `npx lynkeus@<your version>`. An existing workflow is never overwritten, and when another one already runs Lynkeus, `ci setup` says so instead of running the cases twice (`--force` overrides both).

It also checks that the job could install. If `package.json` asks for a `lynkeus`, `lynkeus-agent` or `lynkeus-headless` version that the registry CI will use does not have (a build published only on your machine, say), or the project's `.npmrc` points at a registry on localhost, the plan says the workflow would fail and `--write` does not write it until that version is published or you depend on one that is. A pre-release of Lynkeus (`0.7.7-dev.…`) missing from that registry is expected, and the plan says so rather than asking you to publish it: `--write --force` writes the workflow anyway, and it installs once that build is on the registry. The registry asked is the one in the project's `.npmrc`, else public npm, whatever your own npm settings say.

GitLab CI, CircleCI, Bitrise and EAS Workflows are detected and told what to run; their files are not written. Over MCP the tool is `ci_setup`, and the agent writes only after you agree. `npx lynkeus status` says whether CI runs the cases and, with `gh`, how the last run ended.

## What every job needs

Whatever the host, a job that runs cases needs five things.

1. **Node and your dependencies.** The CLI and the headless host need Node 22 or newer. Install the project's packages as usual; `lynkeus` and `lynkeus-agent` are among them.
2. **The app, running somewhere.** Either hosted in Node by the headless host, or as a debug build on a simulator or an emulator. The next section helps you choose.
3. **A shared token.** The app and the CLI must hold the same token. Locally, `lynkeus init` makes it in `.lynkeus/token`, and everything reads that file. That file is kept out of git, so a job does not have it: set `LYNKEUS_TOKEN` in the job, which wins over the file. In a job that builds or hosts the app itself, any value works, as long as both sides read the same one. An app that passes a token and receives an empty one keeps its agent off, so a job that forgets the variable on the app's side fails to attach rather than run unprotected.
4. **A backend to talk to.** The app under test makes real requests. Run the backend the job tests, with its database and cache, seeded for tests. No shared environment is needed, and no production data is involved.
5. **A fixtures command, if your cases use fixtures.** It is started by `case run` from `cases.fixtures` in `lynkeus.config.json`, so it must be runnable in the job. See [Fixtures](/guides/fixtures/).

The job's result is the exit code of `case run`: 0 when no case failed, 1 otherwise. A case that cannot run on the chosen host is reported as `unsupported` and does not fail the job, and neither does a case marked as a [known bug](/reference/case-format/#a-known-bug) while it fails.

## Choose a host

The **host** is where the app runs during the test. The same cases run on all of them.

| | Headless host | Simulator or emulator |
|---|---|---|
| What runs | The app's JavaScript in Node, native modules mocked | The real debug build |
| Needs | Node, a Linux container is enough | A machine that can run the simulator or emulator, and a build of the app |
| Start time | About 40 seconds | A build, an install and a boot |
| Screenshots and pixel snapshots | No | Yes |
| Contrast in `lint` | No | Yes |
| Camera, push delivery, WebView content, native gestures, native crashes | No (mocked or absent) | Yes |
| Parallel runs | One host per port, scales with cores | One host per port |

The two are not exclusive. One way to split the work is to run the suite on the headless host for every pull request, and the cases that need the native layer on a simulator or an emulator. Steps that only one side needs go under `on: device` or `on: headless` in the case, so the suite stays one set of files.

For what each host can and cannot do, see [Headless](/platforms/headless/), [iOS](/platforms/ios/) and [Android](/platforms/android/).

## Run on the headless host

This is the job with the fewest moving parts: no simulator, no build.

### Before the first run

Set up the headless host locally and commit the result. See [Headless](/platforms/headless/).

```bash
npx lynkeus headless init --auto     # writes the headless entry, mounts the agent
npx lynkeus headless doctor          # lists native modules that still need a mock
npx lynkeus case run --host
```

When that passes on your machine, the job is the same command.

### The command

```bash
npx lynkeus case run --host --out run
```

`--host` starts `lynkeus headless start` for the run and stops it afterward. `--out run` writes the run as a directory, which you can keep as a build artifact or push as a report.

You should see `host: up (its log: …)` once the app is hosted, then each case. If the host has not come up within 180 seconds, the command stops with `the host did not come up within 180 s` followed by the last lines of its output.

If the host dies during a case (it ran out of memory, say) or its app stops answering, the run starts it again before the next case. That case still fails, and its reasons say how the host ended, with its last words and its log. Before each case the run also reads the host's heap, and starts the host again past `--host-heap` percent of its limit (60 unless told), so a case does not begin on a host about to run out. See [Hosts that die](/reference/cli/#hosts-that-die).

In a job the run keeps no live status line, because stderr is not a terminal. Read where it is from the log, or with `--progress json`, which prints one event per line on stdout, or from another step with `npx lynkeus case status run`.

### A plain workflow

This GitHub Actions workflow runs the documented commands and nothing else. Adapt the backend steps to your project.

```yaml title=".github/workflows/lynkeus.yml"
name: lynkeus
on: pull_request

jobs:
  cases:
    runs-on: ubuntu-latest
    env:
      LYNKEUS_TOKEN: ci-token
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci

      # Start the backend this job tests, seeded for tests, on localhost.
      # - run: docker compose up -d --wait

      - run: npx lynkeus case run --host --out run --report run/report.jsonl

      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: lynkeus-run
          path: run
```

`--report <file>` appends one JSON line per case, for a script that reads results.

:::caution
The headless host refuses to reach any network host other than `127.0.0.1` and `localhost` unless you list more in `networkHosts`. That guard exists so an automated run is never pointed at production by accident. In the job, publish the backend on localhost.
:::

### Run cases in parallel

Each job in `case run --jobs` needs its own host on its own port. Let the run start them with `--host-command` and `--keep-hosts` (below), or start them yourself. `LYNKEUS_PORT` moves a host and its driver together, so start one host per port and give the ports to the run:

```bash
LYNKEUS_PORT=8123 npx lynkeus headless start &
LYNKEUS_PORT=8124 npx lynkeus headless start &
LYNKEUS_PORT=8125 npx lynkeus headless start &

npx lynkeus case run --jobs 3 --ports 8123,8124,8125 --out run
```

With `--host-command`, a port in `--ports` that another process already listens on is refused before any host starts: the hosts would dial that process's driver instead of the run's.

The longest cases start first, so the jobs finish together (`--in-order` keeps the order given). Hosts scale with the machine's cores. To have Lynkeus start the hosts, give `--host-command` with `{port}` where the host takes its port: `--host-command 'LYNKEUS_PORT={port} npx lynkeus headless start'` starts a fresh host for every case. Add `--keep-hosts` to start each job's host once and keep it for the job's cases: it is started again before a case when it exited, its app stopped answering, or its heap is past `--host-heap`. `--host-timeout <ms>` (600000 by default) is how long a host may take to attach.

The jobs share one backend. A case that changes what every case sees, such as a global feature flag, declares `exclusive: true` in its frontmatter and runs alone: it waits for the cases in flight to end, no other case starts until it has ended, and its setup is never made ahead. A case waiting to run alone goes before the cases asked for after it.

The backend also sets how many hosts are worth starting. A development server that reloads code as it changes often keeps up with about two apps at once; with more, requests slow to seconds or answer 503 and the run gets longer, not shorter. Size `hosts.count` against the backend the job starts: time the suite with `--jobs 1` and `--jobs 2` first. The time `ci setup` estimates divides the cases' past times by the hosts and says it assumes the backend keeps up; `case status` says when the cases of a running suite take longer than their past runs, and stretches the time left to match.

A long-lived host clears what the app's jest mocks record about their calls every 10 s, which was most of what made its heap grow. What is left grows slowly: a runner that drives hundreds of cases on one host can still restart it when `npx lynkeus call memory` reports too much.

## Run the suite with `lynkeus ci`

`lynkeus ci` does what the plain workflow does by hand: it starts your backend, runs the cases across N headless hosts, and tears everything down. It keeps one host per job and starts it again when it dies or runs short of heap, so a host that dies takes one case with it, not every case after it. It reads a `ci` section of `lynkeus.config.json`:

```json title="lynkeus.config.json"
{
  "ci": {
    "backend": { "up": "docker compose up -d --wait", "down": "docker compose down", "ready": "http://127.0.0.1:3000/up" },
    "hosts": { "count": 2 },
    "push": true
  }
}
```

```bash
npx lynkeus ci
```

Lynkeus knows no backend, so `ci.backend.up` and `down` are your commands, and `ready` is a URL it waits on until it answers. The keys are in [Configuration](/reference/configuration/#ci). The run goes to `lynkeus-run` (`--out` changes it), and with `ci.push` it is pushed. Frames are kept when `ci.hosts.command` names hosts that draw, such as Lynkeus FastSim; the default headless host draws nothing, so the run asks it for none. The exit code is the suite's. When `GITHUB_STEP_SUMMARY` is set, the summary of the run goes to the job's page.

`--dry-run` prints what it would start and runs nothing, which is the way to check the configuration. `--keep-up` leaves the backend up afterward, to look at what a failed run left. The hosts end with the run. The hosts' ports start at `LYNKEUS_PORT` or `port` in the configuration (8123 unless told). A port that another process listens on, such as a `lynkeus mcp` server you left running in the project, or that another case run has claimed, is passed over, and the run says which ports its hosts took. When the run ends, fails or is stopped with Ctrl-C or SIGTERM, every host it started is stopped, even when `case run` itself died. On a normal end `case run` waits for its hosts to exit, so the `▸ stopped N host(s) the run left running` line appears only after a run that died or was killed.

`--affected` runs only the cases that a branch's changes reach:

```bash
npx lynkeus ci --affected --base origin/main
```

It diffs against `--base` (`origin/main` by default), finds the screens the changed files reach, and keeps the cases that touch them, as `lynkeus case impact` does. Which screens a case passes through by pressing is known from its last passing run, recorded in `.lynkeus/seen` (git-ignored). A case with no record runs whenever the change reaches any screen, and the job says how many ran for that reason, so a fresh checkout never runs fewer cases than your machine would. The generated workflows keep the folder between jobs with `actions/cache`; a pull request's first run has no record yet and runs them all, later pushes run only what the change reaches. With no case to run it says so and exits with 0. With cases and no target CI can run them on (`cases.targets` naming only devices, say), it fails, and the comment says nothing was tested and why, so a pull request never goes green untested. When git cannot make that diff (a base that is not in the checkout, or a shallow checkout without the commit where the branch left it), the job fails and says why and how to fix it, instead of passing with nothing run. Check out with `fetch-depth: 0` (or fetch the base), and pass `--on-diff-error all` if you would rather run every case when the diff fails. For a plain job, `npx lynkeus case run $(npx lynkeus case impact --files)` does the same.

Commit the Lynkeus setup (the agent's mount, `lynkeus.headless.tsx`, `lynkeus.config.json`) before you rely on `--affected` or `case impact`. Every case runs with it, so while it is uncommitted, or missing from the base, the diff reaches every case and the answer names the file (`lynkeus.headless.tsx changed, which the cases run with`). Once the base holds it, only what a change reaches is listed.

### On the targets your project declared

When `lynkeus.config.json` lists where cases must pass in `cases.targets` (see [Where a case must pass](/guides/writing-cases/#where-a-case-must-pass)), `lynkeus ci` follows it. Each case runs on its declared targets that a job can start by itself: `headless`, `fastsim:ios` and `fastsim:android`. With `"targets": ["fastsim:ios", "fastsim:android"]`, a job runs every case on FastSim for iOS, then on FastSim for Android, and never on headless.

- The targets run one after another, each with `ci.hosts.count` hosts, so a runner never holds two targets' hosts at once.
- With more than one target, each run goes to its own folder (`lynkeus-run/fastsim-ios`, `lynkeus-run/headless`), and the job summary names each case with its target and links each target's report.
- A FastSim target uses `ci.hosts.command` when that command runs `fastsim-run` on a bundle of the same platform. Otherwise it uses the installed FastSim for that platform and the last bundle of that platform under `.lynkeus`. A `ci.hosts.command` that does not start FastSim is taken to be your own headless host.
- `ios` and `android` need a Simulator, an emulator or a phone, so the job lists them as not run. Check them on a machine that has one, with `case run --on targets`.
- If a declared FastSim target cannot start in the job (FastSim is not installed, or there is no bundle for that platform), the job fails and says the check is incomplete. It does not pass with fewer targets than you declared.

Without `cases.targets`, the job runs every case on `ci.hosts.command`, or on headless hosts, as described above. `--dry-run` shows the plan for each target.

## Run on a simulator or an emulator

Use this for what the headless host cannot show: screenshots, contrast, and anything native. The device here is a simulator or an emulator; an Android phone over USB also works, an iPhone does not.

The job has more to prepare, and those steps are your platform's, not Lynkeus's:

1. Build the **debug** build of the app, with the agent enabled. Lynkeus does not work in a release build: the code that synthesizes touches is not compiled into one.
2. Give the app the token the job will use. In a React Native CLI app the token is written into the development bundle by the `lynkeus-agent/babel` plugin, so start Metro with `LYNKEUS_TOKEN` set in its environment. In an Expo app, start the development server with `EXPO_PUBLIC_LYNKEUS_TOKEN` set to the same value. Both read `.lynkeus/token` when the variable is not set, which a job that has the file (a self-hosted runner) can rely on.
3. Boot the simulator or emulator, install the app and launch it.
4. Run the cases.

```bash
npx lynkeus launch com.example.myapp --clean --attach-timeout 60000
npx lynkeus case run --out run --screenshots
```

`launch` relaunches the app, by its bundle id or application id, and waits for the agent to connect. With `--clean` it also runs the app's `reset` command. When it returns, the app is attached and the cases can start.

Three global flags are useful here. `--app <bundleId>` names the app for commands that launch it. `--device <udid|name>` picks a simulator. `--attach-timeout <ms>` gives the app longer to connect than the default 15 seconds. All three can live in `lynkeus.config.json` as `app`, `device` and `attachTimeout`.

How the app reaches the CLI differs by platform:

- On the iOS simulator, the app dials `localhost:8123`.
- On the Android emulator, the app dials `10.0.2.2:8123`, the emulator's address for the machine that runs it. On an Android phone over USB, the CLI runs `adb reverse` and the app dials `localhost:8123`.

Nothing listens inside the app. It dials out and retries every 1.5 seconds, so the order in which the app and the CLI start does not matter.

## Push a report from CI

A report gives each run a page with its steps, screenshots and failures. See [Reports](/guides/reports/) for the service and its plans.

Store the organization's API key as a secret and add `--push`:

```yaml
- run: npx lynkeus case run --host --out run --push
  env:
    LYNKEUS_REPORTS_URL: https://lynkeus.io
    LYNKEUS_REPORTS_KEY: ${{ secrets.LYNKEUS_REPORTS_KEY }}
```

The report is made when the run starts and fills case by case, so its link works from the first case: the step prints it right away, and you can open it while the suite is still running. A send that fails along the way is tried again at the end. At the end the step prints the link again, and which cases broke or were fixed since the run before. The run records the branch and the commit it was made from, read from the checkout and from GitHub's own variables.

On a simulator or an emulator, add `--screenshots` to keep a frame after every step. `--video` films each case: on a Simulator with `xcrun simctl io recordVideo`, on an emulator with `adb shell screenrecord` (3 minutes at most), and on a host that offers a `record` command, which it names in `hello`. The built-in headless host draws nothing, so a run there has no video. Lynkeus FastSim does film, including when it runs on another machine: the CLI fetches the film from the host at the end of each case. Whether the hosted report keeps a video depends on your organization's plan.

### Comment on the pull request

To leave the link on the pull request, keep the output and post the lines that matter:

```yaml
- run: npx lynkeus case run --host --out run --push | tee lynkeus.log
  shell: bash
- if: always() && github.event_name == 'pull_request'
  run: gh pr comment ${{ github.event.pull_request.number }} --body "$(grep -E '^(report:|newly failing|fixed since)' lynkeus.log)"
  env:
    GH_TOKEN: ${{ github.token }}
```

`if: always()` matters: the comment is most useful when the cases failed.

:::note
With `| tee`, the step's exit code is `tee`'s unless the shell runs with `pipefail`. In GitHub Actions, `shell: bash` on the step turns it on. Without it, the step passes when cases fail.
:::

## Add backend traces

If the backend can export OpenTelemetry traces, add `--traces` and start the backend with its exporter pointed at the run:

```yaml
- run: npx lynkeus case run --host --out run --traces --push
```

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 <your backend start command>
```

Each step of the report then lists the requests the app sent and what the backend did for them. See [Backend traces](/guides/backend-traces/).

## Checks that need no app: `map ci`

One check runs on every pull request with no app, no device and no backend. `map check` reads the source and names the screens a diff can reach.

```bash
npx lynkeus map ci
```

You should see `wrote .github/workflows/lynkeus-map-check.yml (lynkeus@^0.7.7, --depth 4)`. On every pull request, that workflow builds the map from the sources, runs `map check` against the base branch, and keeps one comment on the pull request up to date with the screens the diff reaches. The analysis takes well under a second.

The workflow runs the lynkeus your app depends on: the range in `package.json` for `lynkeus`, or else for `lynkeus-agent` or `lynkeus-headless`, which are released with it. Without one, it runs the release of the CLI that wrote it. A pre-release the app pins (`lynkeus-agent` at `0.7.7-dev.…`) is run as that same build, `lynkeus@0.7.7-dev.…`, so the CLI and the agent it drives never differ. CI cannot install a local path or a development build of the CLI alone, so for those the workflow names the release they lead to (`0.7.7-dev.…` becomes `^0.7.7`) and the command says so. `map ci` then asks the registry CI will use (the project's `.npmrc`, else public npm) whether a release in that range is published; when none is yet, the workflow runs the last release instead (`^0.7.6`) and the command says to move it on once the new one is out. When npm cannot be asked, the range stays and the command says to check it.

`--depth <n>` sets how many imports away the check looks. The default is 4, the same as `case impact` and `ci --affected`, so the comment and the cases the pipeline runs agree. `--force` overwrites an existing workflow file.

`--cases` adds a second job to the same workflow: it runs `lynkeus ci --affected` on every pull request, so the cases the diff reaches run on your project's CI targets (the `headless` and FastSim entries of `cases.targets`). The job runs on `macos-latest` when it includes `fastsim:ios`, and on `ubuntu-latest` otherwise. For each FastSim platform the job installs FastSim (your organization needs FastSim enabled; see [Run cases on Lynkeus FastSim](/guides/fastsim/)) and bundles the app first, since bundles are not committed. The job needs a backend the app can reach (`ci.backend`) and these repository secrets: `LYNKEUS_TOKEN` always, `LYNKEUS_CLOUD_KEY` when it runs FastSim, and `LYNKEUS_REPORTS_KEY` when `ci.push` is on. It is off by default because a job without those fails. When your project declares targets a job can run, `map ci` without `--cases` ends with a line saying what `--cases` would add and which secrets it needs.

Reviewers use the comment to know where to look, and a pipeline can use the same list to decide which cases to run.

## Other checks worth a step

- **Lint against a baseline.** `npx lynkeus lint --baseline <file> --strict` fails when a branch adds a warning to a screen. See [Lint and contrast](/guides/lint-and-contrast/).
- **Tree snapshots.** `npx lynkeus snapshot <name>` exits with code 1 when a screen's structure differs from its baseline, on any host. See [Recording and snapshots](/guides/recording-and-snapshots/).
- **Analytics contracts.** `npx lynkeus funnel check <name>` exits with code 1 when a funnel is broken. See [Analytics events](/guides/analytics-events/).

Each of these acts on the screen the app is showing or on a recorded run, so the job must first bring the app there.

## Common problems

**The run hangs and then fails to attach.** The app never connected. On the headless host, check that the job has a token, `LYNKEUS_TOKEN` or a `.lynkeus/token` file: `headless start` refuses to run without one. On a simulator or an emulator, check that the build is a debug build, that the agent is enabled for the environment the build targets, that Metro (or Expo's development server) was started with the token variable set, and that the app's token equals the job's `LYNKEUS_TOKEN`. If the app's log says `lynkeus: the app passed a token and it is empty`, the variable did not reach the bundle. Then raise `--attach-timeout`.

**`the host failed to start: …`.** The headless host hit a Jest error; the message ends with the last lines of its output. Run `npx lynkeus headless doctor` locally to see which native modules still need a mock, and `npx lynkeus headless doctor --explain "<first line of the error>"` for a specific error.

**The app never leaves the splash screen under the headless host.** A native module Lynkeus does not know, or Node resolving `localhost` to IPv6 while the backend listens on IPv4. Use `127.0.0.1` for the backend's address.

**An environment variable change has no effect under the headless host.** If your Babel configuration inlines environment variables, Jest's transform cache keeps the first value it saw. Remove the cache directory your Jest configuration points at.

**Every case after one fails with `No app attached`.** The host died with that case, out of memory or from a crash, and the run was not using `--host`, so nothing started it again. With `--host`, the run starts the host again before the next case. When you start the hosts yourself, use `--host-command` with `--keep-hosts` instead, or find out why the first one died: the failed case's reasons say how it ended, and `lynkeus call memory` reads a host's heap.

**`port 8123 is held by another lynkeus case run`.** Two runs share a machine and a port. Give each run its own `--ports`, or its own `LYNKEUS_PORT`.

**The job passes although cases were not run.** Read the summary line. `3/5 passed, 2 cannot run on this host` means two cases were `unsupported` on this host. They need the other kind of host.

**`set LYNKEUS_REPORTS_KEY to an API key of your organization (lynkeus.io, API keys); LYNKEUS_REPORTS_URL names another service`.** The key is not set for this step. Check that the secret exists and that the step's `env` passes it.

## Next steps

- [Reports](/guides/reports/): what the pushed report shows.
- [Flaky tests](/guides/flaky-tests/): keep one unreliable test from blocking every pull request.
- [Headless](/platforms/headless/): set up and tune the headless host.
- [Environment variables](/reference/environment-variables/): every `LYNKEUS_*` variable.
