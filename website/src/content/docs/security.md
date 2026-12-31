---
title: Security
description: What the Lynkeus agent exposes and to whom, why it exists only in debug builds, what the token protects, and what the hosted report service stores and for how long.
---

Lynkeus puts code inside your app that lets another process read the screen and press things. That is a capability worth understanding before you adopt it. This page describes exactly what is exposed, to whom, and what keeps it out of the builds your users get. It then covers the hosted report service: what a pushed run contains, who can read it, and when it is deleted.

It is written for the lead who decides whether to adopt Lynkeus, and for the developer who has to configure it safely.

## The short version

- The agent runs in debug builds only. In a release build the native code that synthesizes touches is not compiled in, and the JavaScript that talks to the driver is never loaded.
- The app dials **out** to the local machine. Nothing listens inside the app, and nothing is reachable from the network.
- With a token, the app serves only the driver that knows the secret. If the app asks for a token and the value does not reach it, the agent stays off.
- The headless host refuses to start without a token, and refuses a backend that is not local.
- Nothing leaves your machine unless you push a run to the report service. What you push is deleted when it is older than your organization's plan keeps (see the plans at https://lynkeus.io/pricing).

## What the agent can do

Once a driver is attached, it can do everything the [protocol](/reference/protocol/) describes:

- Read the screen: every element React rendered, with its `testID`, text, value and position.
- Press, type and swipe, as a user would.
- Navigate to any route and open deep links.
- Read the app's recent HTTP requests: method, URL, status and duration, and, while the driver asks for them, their headers and bodies.
- Answer the app's requests with mocks, or lose their answers.
- Read what the app printed: its console and the errors it did not catch.
- Read the trace: routes, requests, store changes and analytics events.
- Run any command the app registered with `qa.register`, and read any store it exposed with `qa.observe`.

That is the same reach as a person holding the phone with a debugger attached. The sections below are about making sure only your own tests have it.

### What the agent does not record

The agent limits what it reads in three places.

| Data | What is kept |
|---|---|
| Inputs with `secureTextEntry` | The value is masked with `•`. A password never appears in a screen listing. |
| HTTP requests | Method, URL, status and duration. In the URL, the value of a query parameter named like a secret (`token`, `accessToken`, `api_key`, `password`, `otp`) is replaced with `…`, and so is what follows a path word such as `token` or `session`. Headers and bodies are kept only while a driver asks for them (`case run --out` does, for the report, and stops at the end of each case). Then a header or a JSON field named like a secret (a password, a PIN, an OTP, a token, an API key, an authorization header, a cookie, a card number or CVV, an SSN) is replaced with `…`, and a body is cut at 16,000 characters. |
| Store changes in the trace | Which top-level keys changed, with short values. An object is reduced to its number of keys and an array to its length, a string longer than 80 characters is cut, and the value under a key named like a secret (`token`, `password`, `apiKey`, `sessionId`) is replaced with `…`. A trace is part of what a report uploads, so secrets and payloads do not land in it. |

Names are read by word, so `monkey` and `statusCode` stay readable. The full rule is in the [protocol reference](/reference/protocol/). The same rule covers two things that are otherwise kept whole, and you control both:

- The `stores` command returns the whole state of a store you passed to `qa.observe`. A secret under a key that does not read as one is shown, so observe a store only if a test may read it.
- The properties you pass to `qa.event`.

## Debug builds only

The agent is built so that it cannot run in a release build, at two levels.

**Native code.** The part that synthesizes touches is compiled per build.

- On iOS it is wrapped in `#if DEBUG`. The symbols do not exist in a release binary. This matters for more than safety: touch synthesis uses private UIKit API, the technique KIF and Detox rely on, and it must never reach App Store review.
- On Android the module checks the application's `FLAG_DEBUGGABLE` flag and refuses every call unless the app is debuggable.

**JavaScript.** `enabled` defaults to `enabledByDefault()`, which is true only in a development build (`__DEV__`) and on a Lynkeus FastSim host. A store build has neither: `__DEV__` is false in a release bundle, and the marker only a FastSim host sets is not there. A store build cannot reach the host, so the default is false. When it is false, `auto()` returns at once and `<Lynkeus>` never loads the client: the code that reads the screen and talks to the driver. The package is in the release bundle and does nothing there. The client is loaded only when the agent is enabled, whichever way the app imports the package and whatever Metro is configured to inline.

### Gate `enabled` on your environment

A debug build is not always a safe build. A debug build pointed at your production backend, with real accounts, should not run the agent.

```js title="index.js"
import { auto } from 'lynkeus-agent/auto';

auto({
  token: process.env.LYNKEUS_TOKEN,
  enabled: enabledByDefault() && config.ENV !== 'prod',
});
```

:::caution
Never set `enabled` to `true` unconditionally, and never write a gate that can be true where the default is false, such as `config.ENV !== 'prod'` alone: in a release bundle that is true for every non-production environment, including a staging build you ship to testers. Start from `enabledByDefault()`, which you import from `lynkeus-agent`, and only narrow it. Do not start from `__DEV__` alone either: FastSim runs a release bundle, where it is false, so the agent would be off there.

`lynkeus init` writes `auto({ token })` with no `enabled`, so the default applies and the guarantees above hold without you doing anything.
:::

## The connection

The direction of the connection is the main protection. The app is the client: it dials the driver. The driver is the server.

| | |
|---|---|
| Where the app dials | `localhost` on iOS. `10.0.2.2`, the emulator's address for the host machine, on Android. |
| Where the driver listens | `127.0.0.1`: the loopback interface, not the network. |
| What listens inside the app | Nothing. |

So another device on the same Wi-Fi cannot reach the agent: there is no port to connect to. What remains is other software on the same machine, which could listen on the port the app dials. That is what the token is for.

## The token

The **token** is a secret shared by the app and its driver. When the app is mounted with one, the driver must present the same value as its first message. Until it does, the app answers every request with `unauthenticated` and serves nothing.

```js
auto({ token: process.env.LYNKEUS_TOKEN });
```

`lynkeus init` makes the project's token: 48 random hexadecimal characters in `.lynkeus/token`, readable by your user only and kept out of git by `.lynkeus/.gitignore`. The CLI, `lynkeus mcp`, the headless host and the Babel plugin that writes it into the app read it from there. `LYNKEUS_TOKEN` in the environment wins over the file:

```bash
export LYNKEUS_TOKEN=<the same value>
lynkeus screen
```

Without a token the agent stays off. Since 0.7.0 an app that passes no `token` at all no longer serves whoever connects. `allowUnauthenticated: true` in the agent's options brings that back; use it only in an isolated test environment, where no other process can reach the port. Wherever the app can reach anything that matters (a shared staging backend, a CI runner that runs other jobs), give it a token.

### A token that does not arrive

If the token is missing or its value arrives empty, the agent stays off and writes the reason to the app's log. It never falls back to serving any driver.

```text
lynkeus: the app passed a token and it is empty, so the agent stays off. …
```

This case is common, not exotic. React Native gives the app no environment, so `process.env.LYNKEUS_TOKEN` is `undefined` inside a bundle unless something writes it there. The `lynkeus-agent/babel` plugin does, with `LYNKEUS_TOKEN` from Metro's environment or else the project's `.lynkeus/token`, and `lynkeus init` adds it to `babel.config.js`. Metro must be started once with `--reset-cache` after the value is made or changes.

The plugin writes the token into a development bundle only. A release bundle is left alone: a developer's secret has no place in a build that ships. The one release bundle it writes into is a bundle made for Lynkeus FastSim; your store build never gets the token.

:::note[Since 0.3.0]
Before 0.3.0 an empty token meant "no token", and the agent served any driver that connected. In a React Native app without the plugin, that was every app that read `process.env.LYNKEUS_TOKEN`.
:::

### Handling the token

Treat the token like any other secret:

- Do not commit it. `.lynkeus/token` is kept out of git for you; in CI, keep the value in the CI's secret store and pass it as `LYNKEUS_TOKEN`.
- Use one per machine or per pipeline rather than one for everybody. `lynkeus init` makes a new one on each machine where the project has none.
- It is written into the development bundle of the app that reads it, so do not reuse a secret that protects something else.

In an Expo app the app reads the token from `EXPO_PUBLIC_LYNKEUS_TOKEN`, because Expo only inlines variables with that prefix, and the Babel plugin is not needed. `lynkeus init` writes it to `.env.local`, which Expo's template keeps out of git. The value ends up in the bundle of your development build, which is the same exposure as any other build-time token.

## The headless host

The headless host runs your app's JavaScript in Node, usually against a real backend. Because nothing about it is tied to a simulator on a developer's desk, it has stricter defaults.

- **It refuses to start without a token.** `lynkeus headless start` stops with an error unless `LYNKEUS_TOKEN` is set or the project has `.lynkeus/token`.
- **It refuses hosts that are not local.** With `network: 'real'`, the host lets the app reach only the hosts in `networkHosts`, which defaults to loopback. A request to anything else is refused at once.
- **The fence also covers the API address.** The generated entry does not check the app's API address itself. If the app reads a non-local one, its requests are refused at once, like any other non-local host. Requests that a `lynkeus mock` rule answers are the one exception: they never leave the process, so they are answered even for hosts outside `networkHosts`.

An automated test pointed at production by accident is exactly what this prevents. If you widen `networkHosts`, you widen what the host can reach.

## Tests that act on their own

Two commands press things without a script: `smoke` and `crawl`.

`crawl` is careful by default. Every press happens, but the moment one makes the app write (a `POST`, `PUT`, `PATCH` or `DELETE`), the crawl reports it, stops exploring past it and never presses that control again. That first press did write: `--read-only` answers every write with a 403 instead, before it leaves the app. `--press-anything` turns that off and is for a disposable environment only.

Lynkeus ships no list of dangerous controls, because which controls are irreversible depends on your app. List yours under `crawl.never` in `lynkeus.config.json`. See [Configuration](/reference/configuration/#smoke-and-crawl).

## What stays on your machine

Everything Lynkeus learns is written as files under `.lynkeus/` in the app's folder: the graph, recorded screens, snapshots, run artifacts, and the project's token. No server is involved. A run goes somewhere else only when you ask for it, with `case run --push` or `report push`.

Run directories and `.lynkeus/runs/` can hold screenshots and screen listings of your app. Decide deliberately whether to commit them or upload them as CI artifacts.

## The hosted report service

The report service at [lynkeus.io](https://lynkeus.io) is optional and separate from the open-source tool. It stores runs you push so that your team can open them as a report.

### What a pushed run contains

`lynkeus report push` and `case run --push` upload the run directory that `case run --out` wrote:

| File | Contains |
|---|---|
| `run.json` | When the run started and ended, the platform, the totals, and the git branch and commit, the repository's web address (without credentials) and the names of up to 20 files with changes no commit has. |
| `cases.jsonl` | For each case: its id, title, description and file path, and each step as the case words it, with its result, duration and error. |
| Frames | A screenshot after each app step, when you ran with `--screenshots`. |
| Films | A video of each case, when you ran with `--video`. |

A line of `cases.jsonl` can also carry:

- The analytics events each step caused, with their properties.
- The requests the app sent during each step, with their headers and bodies as described in [What the agent does not record](#what-the-agent-does-not-record), and what the app printed: its console, the errors it did not catch, and its native log.
- For a failed case, its evidence: the screen listing at the failure, the last requests (status, method and URL) and the diagnosis.
- With `--traces`, what your backend did for each step: the spans it exported, with their attributes, such as a route, a status, a table or a job class.

The service also records the project name you push under.

:::caution
A report shows what your app showed. If a test logs in as a real person, that person's name and data are in the screenshots. Run tests against test data: in CI, run the backend the job tests, seeded for tests, so that no production data is involved.
:::

Step text is stored as it is written in the case file. A password written out in an `app.type` step is part of that text, while a reference such as `{{u.password}}` is stored as the reference. Use throwaway credentials in cases, and pass them by reference.

### Who can read a report

| Access | Who |
|---|---|
| The report's link | Anyone who has it. The link contains a token that is the run's own and cannot be guessed, and opening it does not require signing in. Share it as you would share the report itself. |
| The dashboard and the list of runs | Members of your organization, signed in with Google or GitHub. |
| The API | Whoever holds one of your organization's API keys. |
| AI clients over MCP | A client a member connected and approved, signed in as that member. It can only read. A member can disconnect it under **Members**. |

### API keys

A key identifies your organization to the API. `LYNKEUS_REPORTS_KEY` holds it.

- A key is shown once, when you create it. The service stores only a hash of it, so it cannot show it to you again.
- Create one key per pipeline, so that you can revoke one without stopping the others.
- In CI, keep it in the CI's secret store.

### How long a run is kept

How long runs, frames and films are kept depends on your organization's plan; see the plans at https://lynkeus.io/pricing. A file the plan does not keep is left out of the upload, and the command says so.

A job runs every day and deletes the runs older than the plan keeps, together with their files. Deletion is by the run's age, counted from when it was pushed.

## A checklist

Before you rely on Lynkeus in a team:

1. `enabled` is left at its default, or is `enabledByDefault() && <your environment check>`, never a check that can be true where the default is false.
2. A token is set in CI and on any machine that reaches a shared backend.
3. The token and the report key are in secret stores, not in the repository.
4. Tests run against test data, with throwaway credentials.
5. `crawl.never` lists the controls a crawl must not press.
6. The headless host's `networkHosts` still allows only loopback.
