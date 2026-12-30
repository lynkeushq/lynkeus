---
title: Environment variables
description: Every environment variable Lynkeus reads or sets, which part reads it, and what it changes.
---

Lynkeus reads a small number of environment variables. Most of them carry what differs between machines and should not be committed: a port, a key, a secret that overrides the project's. This page lists each one, says which part of Lynkeus reads it, and what it does.

Three parts can read the environment, and it matters which:

- The **CLI**: the `lynkeus` command, on your machine or in CI.
- The **headless host**: the app running in Node, started by `lynkeus headless start`.
- **Your app**: the agent itself reads no environment variable. It receives its options from your code (`auto({ token, port })`), and your code decides where those values come from. React Native gives the app no environment at all, so a variable reaches the app only if something writes its value into the bundle when the bundle is made. For the token, the `lynkeus-agent/babel` plugin does that.

## Summary

| Variable | Read by | Purpose |
|---|---|---|
| [`LYNKEUS_TOKEN`](#lynkeus_token) | CLI, headless host, Metro through `lynkeus-agent/babel` | The shared secret between the app and its driver. |
| [`LYNKEUS_PORT`](#lynkeus_port) | CLI, headless host | The port the driver listens on. |
| [`LYNKEUS_HOST`](#lynkeus_host) | headless host | Where the driver is listening. |
| [`LYNKEUS_DEVICE`](#lynkeus_device) | CLI | The simulator or emulator to use. |
| [`LYNKEUS_APP_ID`](#lynkeus_app_id) | CLI | The app's bundle id. |
| [`LYNKEUS_ATTACH_TIMEOUT_MS`](#lynkeus_attach_timeout_ms) | CLI | How long to wait for the app to attach. |
| [`LYNKEUS_CONFIG`](#lynkeus_config) | CLI | A second configuration file. |
| [`LYNKEUS_SEED`](#lynkeus_seed) | CLI | Makes random values in cases repeatable. |
| [`LYNKEUS_LOCALE`](#lynkeus_locale-lynkeus_time_zone-and-lynkeus_epoch) | CLI, headless host | The language tag a run launches its host with. |
| [`LYNKEUS_TIME_ZONE`](#lynkeus_locale-lynkeus_time_zone-and-lynkeus_epoch) | CLI, headless host | The time zone a run launches its host with. |
| [`LYNKEUS_EPOCH`](#lynkeus_locale-lynkeus_time_zone-and-lynkeus_epoch) | CLI, headless host | The instant the app's clock starts at. |
| [`LYNKEUS_RECORD_SCREENS`](#lynkeus_record_screens) | CLI | Records the structure of every screen read. |
| [`LYNKEUS_LAUNCH_ARGS_DIR`](#lynkeus_launch_args_dir) | CLI | Where the language set with `os language` is kept for later launches. |
| [`LYNKEUS_LOCK_DIR` and `LYNKEUS_PICK_PORTS_FROM`](#lynkeus_lock_dir-and-lynkeus_pick_ports_from) | CLI | Keep a set of runs apart from the other runs on the machine. |
| [`LYNKEUS_REPORTS_URL`](#lynkeus_reports_url-and-lynkeus_reports_key) | CLI | The address of the hosted report service. |
| [`LYNKEUS_REPORTS_KEY`](#lynkeus_reports_url-and-lynkeus_reports_key) | CLI | The organization's API key for that service. |

Where a value can also be given as a flag or in `lynkeus.config.json`, flags win over the environment, and the environment wins over the file.

## Connection

### `LYNKEUS_TOKEN`

The shared secret between the app and its driver. When the app was mounted with a token, it serves only a driver that presents the same one.

You usually do not set it. `lynkeus init` (and `lynkeus headless init`) makes a token for the project in `.lynkeus/token`, writes a `.lynkeus/.gitignore` that keeps it out of git, and every part below reads that file when the variable is not set. Set `LYNKEUS_TOKEN` to override the file, for example in CI, where the file does not exist.

- The **CLI** reads it, else `.lynkeus/token`, and presents it to the app when the app attaches.
- **`lynkeus headless start`** needs one of the two and refuses to start without it. The hosted app uses its value as the agent's token.
- **Your app** gets the token from your code. The common form is `auto({ token: process.env.LYNKEUS_TOKEN })`. Inside a React Native bundle that expression is `undefined` unless something writes the value there.
- **Metro**, when `babel.config.js` lists the `lynkeus-agent/babel` plugin, writes the token wherever the app reads `process.env.LYNKEUS_TOKEN`: the variable's value, else the one in `.lynkeus/token`. It does so in a development bundle only, never a release one. `lynkeus init` adds the plugin. Since 0.3.0.

```bash
export LYNKEUS_TOKEN=$(openssl rand -hex 16)
```

When you set it, set it in the shell that starts Metro as well as in the one that runs the CLI. Metro keeps what it has transformed, so after the value changes, start Metro once with `--reset-cache`.

Both ends must hold the same value. When they do not, the app never attaches. See [Security](/security/) for what the token protects.

:::caution[Since 0.3.0]
If the app passes no token, or the value arrives empty because Metro was started without the variable, the plugin is missing, or Metro's cache is stale, the agent stays off and the app logs `lynkeus: the app passed a token and it is empty`. It never falls back to serving any driver. See [Troubleshooting](/troubleshooting/#the-app-logs-lynkeus-the-app-passed-a-token-and-it-is-empty).
:::

:::note
In an Expo app, only variables that start with `EXPO_PUBLIC_` are inlined into the bundle. The app reads the token from `EXPO_PUBLIC_LYNKEUS_TOKEN`. `lynkeus init` writes that variable, with the project's token, to `.env.local`, which Expo reads and its template keeps out of git. Restart the development server after it does. A value in the environment wins over the file; if you set `LYNKEUS_TOKEN` yourself, give `EXPO_PUBLIC_LYNKEUS_TOKEN` the same value. An Expo app does not need the Babel plugin.
:::

### `LYNKEUS_PORT`

The port the driver listens on and the app dials. Default: `port` in `lynkeus.config.json`, else `8123`.

- The **CLI** listens on it.
- **`lynkeus headless start`** writes it into the host it starts, so the host and its driver move together.
- **Your app** on a simulator or an emulator dials the `port` you pass to `auto()` or `<Lynkeus>`. To move it, change that option too.

Use it to run several app and driver pairs on one machine: each pair gets its own port.

```bash
LYNKEUS_PORT=8124 lynkeus headless start
LYNKEUS_PORT=8124 lynkeus screen
```

### `LYNKEUS_HOST`

Read by the headless host. It says where the driver is listening, for a host that does not run in the same place as its driver, such as a container dialing out. Without it, the host dials the agent's default address.

### `LYNKEUS_DEVICE`

Read by the CLI. The simulator to use, by udid or by name, or an Android emulator by its `adb` serial. The same as `--device` and as `device` in `lynkeus.config.json`. Without any of them, the CLI takes the first booted simulator, or, for an app that says it runs on Android, the first device `adb devices` lists.

### `LYNKEUS_APP_ID`

Read by the CLI. The app's bundle id (iOS) or application id (Android), used to launch the app and by the simulator commands. The same as `--app` and as `app` in `lynkeus.config.json`.

### `LYNKEUS_ATTACH_TIMEOUT_MS`

Read by the CLI. How long, in milliseconds, a command waits for the app to attach before it gives up. The same as `--attach-timeout` and as `attachTimeout` in `lynkeus.config.json`. Default: `15000`.

## Configuration and cases

### `LYNKEUS_CONFIG`

Read by the CLI. The path of a second configuration file, read after the app's own `lynkeus.config.json`. Each top-level key it defines replaces the app's key of the same name, and the paths under its `cases` are relative to it.

Use it when tests and fixtures live in a repository of their own:

```bash
LYNKEUS_CONFIG=../myapp-tests/lynkeus.config.json lynkeus case run
```

See [Configuration](/reference/configuration/).

### `LYNKEUS_SEED`

Read by the CLI when it runs cases. With it set to anything, `{{random.letters}}` and `{{random.digits}}` give the same values on every run of a case. Each case still draws different values from the case beside it. Without it, the values are new on every run.

Use it when you compare the screens of two runs: the names and numbers on them are then the same.

```bash
LYNKEUS_SEED=1 lynkeus case run --out run --screenshots
```

`--seed` and `launch.seed` in `lynkeus.config.json` win over the variable. A host the run starts also receives it, and the headless host then makes `Math.random` repeat. A host that `--host-command` starts for a case gets the seed with the case's id (`<seed>:<case id>`), so each case draws its own values, as a fresh install on a phone does, and an id the app keeps for its install does not repeat from case to case. See [Launch facts](/reference/cli/#launch-facts).

:::note[Since 0.3.0]
`LYNKEUS_SEED` arrived in version 0.3.0.
:::

### `LYNKEUS_LOCALE`, `LYNKEUS_TIME_ZONE` and `LYNKEUS_EPOCH`

Read by the CLI as the lowest-priority source of `--locale`, `--time-zone` and `--epoch`, and by a host the run starts. For a host started by `case run --host` or `--host-command`, the CLI sets them in the host's environment (and `TZ` with the time zone), so you rarely set them yourself. The headless host reads them: `react-native-localize` answers the locale and time zone, and `Date` starts at the epoch. [Lynkeus FastSim](/guides/fastsim/) reads them as the defaults of its `--locale`, `--timezone` and `--epoch` flags.

```bash
LYNKEUS_TIME_ZONE=Europe/Madrid LYNKEUS_EPOCH=2026-03-01T09:00:00Z lynkeus case run --host
```

### `LYNKEUS_RECORD_SCREENS`

Read by the CLI. Set to `1`, every `lynkeus screen` read keeps the screen's structure under `.lynkeus/screens/` and reports what changed since the last read, as `lynkeus screen --record` does. `lynkeus map changes` reads what was kept.

Any value other than `1` leaves it off.

### `LYNKEUS_LAUNCH_ARGS_DIR`

Read by the CLI. An iOS Simulator forgets an app's launch arguments when the app closes, so [`os language`](/reference/cli/#lynkeus-os-language) keeps them in a file per Simulator, and every later launch Lynkeus makes of that app passes them again. This variable moves those files. The default is `lynkeus/launch-args` under `XDG_CACHE_HOME`, or under `~/.cache` when that is not set. Android keeps an app's language itself and does not use it.

### `LYNKEUS_LOCK_DIR` and `LYNKEUS_PICK_PORTS_FROM`

Read by the CLI. A `case run` claims its driver ports with a file per port in the machine's temporary folder, so two runs on one machine do not drive the same app; another run that finds a port claimed refuses to start. When a run picks free ports itself (`--jobs`, `--host`, `--host-command` without `--ports`), it counts up from the port after the default one.

`LYNKEUS_LOCK_DIR` moves the claim files to another folder, and `LYNKEUS_PICK_PORTS_FROM` sets the lowest port a run picks. Set both for processes that must never meet the real runs on the machine. Lynkeus's own unit tests do this, and so can a sandbox or a second CI job on a shared runner that uses ports of its own. Runs with different values do not see each other's claims, so give them ports that cannot overlap.

```bash
LYNKEUS_LOCK_DIR=$(mktemp -d) LYNKEUS_PICK_PORTS_FROM=40000 npx lynkeus case run --jobs 4 --host
```

## Hosted reports

### `LYNKEUS_REPORTS_URL` and `LYNKEUS_REPORTS_KEY`

Read by the CLI, for runs it uploads (`case run`, `evidence` and `ci`), `status`, `lynkeus reports` and the `lynkeus report` commands that talk to the service (all but `report prune`). `LYNKEUS_REPORTS_KEY` is your organization's API key; without it, the CLI reads the line in `.lynkeus/reports.env`, which `lynkeus reports setup` makes and git ignores. `LYNKEUS_REPORTS_URL` is the address of the report service, `https://lynkeus.io` unless you set another.

The service address must use HTTPS, with loopback (`localhost`, `127.0.0.1`, `::1`) allowed for a service on your own machine, and it must not embed credentials. An upload follows no redirects, so a service that moved cannot send your key somewhere else: if a push fails with `the reports service must use HTTPS outside loopback`, set `LYNKEUS_REPORTS_URL` to the address the service answers on directly. A file in the run folder that is a symlink, or a hard link pointing outside it, is refused (`file path escapes the run directory`) instead of its target being sent.

The key is required to talk to the service. The `report` commands stop without one:

```text
set LYNKEUS_REPORTS_KEY to an API key of your organization (lynkeus.io, API keys), or run `lynkeus reports setup` for a key file; LYNKEUS_REPORTS_URL names another service
```

A run that was to be uploaded runs all the same and says it was not.

```bash
export LYNKEUS_REPORTS_KEY=lk_…
lynkeus case run --out run --screenshots --push
```

The key is a secret: in CI, keep it in the CI's secret store. See [Reports](/guides/reports/).

`lynkeus relay` reads the same two variables (not the key file), and `LYNKEUS_CLOUD_KEY` as a fallback for the key.

## Variables that are not Lynkeus's own

Lynkeus reads or sets a few variables that belong to other tools.

| Variable | Read or set by | What happens |
|---|---|---|
| `GITHUB_HEAD_REF`, `GITHUB_REF_NAME` | CLI, `case run --out` | The branch written into `run.json`, in that order of preference. Outside GitHub Actions, the branch comes from `git`. |
| `NODE_OPTIONS` | CLI, `headless start` | The CLI appends `--dns-result-order=ipv4first` for the host it starts, because Node resolves `localhost` to IPv6 first and local backends usually listen on IPv4 only. What you set is kept. |
| `CI` | CLI | When set, `case run` leaves out its live status line, as it does when stderr is not a terminal. `headless start` sets it to `1` for the jest process that hosts the app. |
| `GITHUB_STEP_SUMMARY` | CLI, `lynkeus ci` | When set, `lynkeus ci` appends the run's summary to that file, which GitHub Actions shows on the job's page. |
| The variable your app reads its API address from (detected; `apiEnv` overrides) | The app, under `headless start` | Lynkeus sets it from `apiUrl` when the environment does not. There is no default name. The host does not check its value: the network fence keeps the app off hosts that are not local. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Your backend | Not read by Lynkeus. With `case run --traces`, point your backend's exporter at `http://localhost:4318` (or the port given with `--traces-port`). |
| `EXPO_PUBLIC_LYNKEUS_TOKEN` | Your Expo app | How an Expo app receives the token: Expo inlines it, with no Babel plugin. `lynkeus init` writes it to `.env.local`, and `lynkeus status` checks that it is there. |
| `LYNKEUS_HEADLESS` | Set by `headless start` | Set to `1` for the jest process that hosts the app, so the app's jest setup can tell a host from its unit tests. A setup that stubs a native SDK whole for unit tests can leave it real when this is set, so that the call reaches a [native mock](/reference/configuration/#casesnativemocks). |

Three more places hand the environment through:

- `{{env.NAME}}` in a case reads any variable of the process running `lynkeus case run`.
- The fixtures command and `exec` steps inherit the CLI's environment. `cases.fixtures.env` in `lynkeus.config.json` adds to it for the fixtures command.
- The headless host inherits the CLI's environment, so the variables your app reads are the ones you exported before `lynkeus headless start`.

:::caution
If your babel configuration inlines environment variables, jest's transform cache keeps the first value it saw. `headless start` keeps one cache per value of the API variable (under `.lynkeus/jest-cache/`), so changing the backend address is safe. After changing any other variable the hosted app reads, delete `.lynkeus/jest-cache/`.
:::
