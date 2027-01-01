---
title: AI agents
description: Let an AI agent drive your app through lynkeus mcp, and tell it how to read a screen, move around and diagnose a failure.
---

An AI agent that tests an app from screenshots pays twice: each picture costs many tokens, and the answer it extracts is a guess. Through Lynkeus the agent reads the screen as structured text (routes, testIDs, labels, states) and acts on facts.

`lynkeus mcp` serves the Lynkeus commands as tools over MCP, the Model Context Protocol that Claude, Cursor and other AI clients use to call tools. The agent can set Lynkeus up in your app, drive it, write cases and run them. This guide shows how to connect it, which tools it serves, and what to put in the agent's instructions.

## Before you start

- A React Native app, bare or Expo, that you can build and open in a simulator or emulator.
- An AI client that supports MCP servers over stdio.

:::note[Since 0.4.0]
The server sets the app up itself (`init`, `status`) and runs cases (`case_run`). With an earlier version, install the agent as [Installation](/getting-started/installation-react-native/) explains, set `LYNKEUS_TOKEN` in the environment the client starts the server in, and run cases from a terminal.
:::

## Step 1: Connect the server

`lynkeus mcp` is a stdio server: the AI client starts it as a child process and talks to it over standard input and output. In Claude Code, from the app's folder:

```bash
claude mcp add lynkeus -- npx -y lynkeus mcp
```

In Cursor, in `.cursor/mcp.json`:

```json
{ "mcpServers": { "lynkeus": { "command": "npx", "args": ["-y", "lynkeus", "mcp"] } } }
```

The server works in the folder the client starts it in, or the one `--root <dir>` names. To let the agent push runs to lynkeus.io, add `LYNKEUS_REPORTS_KEY` with an API key of your organization to the server's environment (`-e LYNKEUS_REPORTS_KEY=lk_…` in Claude Code); the API keys page there shows the line with the key in it.

You should see the client list the Lynkeus tools.

## Step 2: Let the agent set Lynkeus up

Ask the agent, in plain words:

```text
Set lynkeus up in this app.
```

The server tells the model the order to follow when it connects. The agent calls `status`, which lists what the project has and what each missing piece needs, then `init`, which installs `lynkeus-agent`, mounts it from the app's entry and makes the project's token in `.lynkeus/token` (kept out of git). Nobody sets a variable: the app's bundle, the CLI and the server all read that file. It also installs the [Lynkeus skill](#the-lynkeus-skill) in `.claude/skills/lynkeus` and two [subagents](#subagents-for-routine-work) in `.claude/agents`.

The agent has native code, so the app is built again. The `setup` tool does all of it in one call: `init` when the agent is not set up, then for each platform the device, Metro (started with its own log when it is not running), the project's own development build (`npx expo run:ios --no-bundler`, `npx react-native run-android --no-packager`), the launch and the wait until the app attaches, then `status`. It answers a line per step and keeps the build and Metro logs, and `init`'s and `status`'s whole answers, in `.lynkeus/runs/setup`. A failed step comes back with its last log lines and the log's path. Run it again after a fix: the steps already done are said and skipped, and a build that is installed is launched, not made again (`rebuild` makes it again). Before an iOS build of a bare React Native app, `setup` installs its CocoaPods when `ios/Pods` or `Podfile.lock` is missing, out of step, or lacks a native module the app depends on, such as the agent `init` just added: `bundle exec pod install` when the project has a Gemfile, else `pod install`. On a Simulator, `setup` opens a development build with expo-dev-client itself, pointed at its Metro, and does the same when the build installs but Expo's own step to open it fails, which happens with another Simulator booted.

Which platforms: `platform` when given, else the `ios` and `android` in `cases.targets`, else the ones the app builds for. Which device: a booted Simulator, or a running emulator or phone. With none up, `setup` boots only the one the project names, `device` (a Simulator's name or udid) or `avd` (an emulator) in `lynkeus.config.json`, and says it booted it, so the agent shuts it down when it is done. It never wipes a device. While it builds, it reports progress to clients that ask for it.

To run without a simulator, ask it to set the app up headless: `headless_init` installs jest, Testing Library and `lynkeus-headless` and writes the entry, `headless_doctor` names any native module still to mock, and cases then run in Node with `case_run` and `host`. The app's backend must be local; `apiUrl` in `lynkeus.config.json` gives it to the host.

An attached app is only the first part. Cases also need a backend, test data and a way to sign in, and those differ in every project. `setup_guide` takes the agent through them in order: what to look at in the repository before asking, what to ask you, the options with what each costs, and what proves the step is done. The agent brings the context and you make the choices; your answers stay in `lynkeus.config.json`, so another session picks up where this one ended. See [`lynkeus setup guide`](/reference/cli/#lynkeus-setup-guide).

## Step 3: Ask for a test

```text
Write a test for the sign-in screen, run it and push the run.
```

The agent calls `case_init` the first time, which writes an example case and the format beside it, drives the app to the screen with `press`, `type` and `wait`, writes the case as a markdown file and runs it with `case_run`. A case that fails comes back with the screen it failed on and the reason, so the agent fixes the case or reports the app's bug. With `push`, the run goes to lynkeus.io and the agent prints its address as soon as the run starts; the report fills in case by case.

To start from what is on screen, `case_here` drafts a case that passes as the app is now; `case_new` drafts one for another screen, with the way there and the setup the fixtures server offers. When an existing case already reaches that screen, the way is that case's steps, and the draft names the case: the agent reuses navigation that works instead of finding it again by hand, which costs many tokens. `fixtures_describe` lists what that server can prepare in the backend.

A long case is easier to read in parts. The format `case_init` writes tells the agent to open each part of `steps` with a numbered comment (`# 3 A wrong PIN`), numbered like the `expected` list; reports group the steps by those sections.

When a case mocks an answer (`app.mock`), `requests`, `trace` and the evidence of a failure mark it `(mocked)`, and a failure is never put down to the backend for an answer the case made. The agent can tell its own mock from a real server error.

### A long suite

For a suite that takes minutes, ask the agent to run it side by side:

```text
Run every case headless, three at a time, and tell me how it goes.
```

`case_run` takes `jobs`, `ports` and `host_command`: each job gets its own host, which `host_command` starts for every case. A case that changes something every case sees, such as a global feature flag, declares `exclusive: true` in its frontmatter and runs alone. With `host`, the run starts the headless host again when it dies during a case or its heap passes `host_heap` percent of its limit, so one crash does not fail every case after it.

A case is done when it passes on your project's targets, the list in `cases.targets` in `lynkeus.config.json` (a case can declare its own with `targets:` in its frontmatter). The agent checks with one `case_run` with `on: targets`: it runs each case on its targets at the same time, and only there, and answers one line per case per target. A declared target the machine is missing is named with the reason and the check is reported incomplete. If your project has no targets yet, the agent asks you which ones matter; `status` proposes a value from what the machine has. `on: all` still runs every target the machine has, when you ask for it.

While the run goes on, `case_status` says where it is: cases done and failed, what each job runs and in which section, and the time left. Any client can call it, and so can a person, with `npx lynkeus case status` in another terminal. A client that sends a progress token with `case_run` or `evidence` also gets an MCP progress notification for everything the run does: each case starting (with its attempt) and ending (with its result, how long it took and the lane's count of cases done, such as `2/10 done`), and each step starting and ending (`step 3/6`, the step, its time). On a run with several targets, each line starts with its target, such as `[fastsim:ios] sign-in · step 4/6 ✅ app.press #login-submit · 117 ms`, so the lanes interleave readably. Clients show these notifications in their interface; they don't enter the model's context, and the tool's answer stays as short as before. While one step waits a long time, the run's status line repeats at least every 20 seconds, so the client doesn't give up on a call that is still working. `setup` reports each of its steps and build lines the same way. Over MCP, a run stops after `budget` seconds (1500 unless the agent passes another value, or `0` for none): the answer lists what ran and names the cases it didn't reach, for the agent to run in another call. Cancelling the call stops the run the same way `case_stop` does: no step starts after it, the hosts it started are stopped and a running `exec` command is killed. A step that runs past its own `timeoutMs` plus 30 seconds (180 seconds when it names none, or `cases.stepCeilingMs`) fails as stuck instead of holding the run.

### Ask to see the app in a state

Not every request is a test. "Open the app signed in as a user from Argentina with a balance" needs no case and no report. The agent starts Lynkeus FastSim with a window (`fastsim_start` with `window`), finds the project's data commands with `fixtures_describe`, and runs them with the project's sign-in macro through `steps`. The app stays open in that state, and you use it with the mouse or keep asking the agent to press and type.

This works once the project is prepared: `backend` in `lynkeus.config.json` says how to start the backend, and the fixtures describe what each command makes. `setup_guide` says whether that is the case. If it is not, that part is a one-time job for an engineer of the project.

To stop on the last screen of a case that already exists, ask for that case with `leave_open`. `shot` gives back a picture of that screen instead, and `pace` slows the steps so you can follow them.

## Step 4: Choose the tool set

The server comes in two sizes. The size matters because tool definitions are sent to the model on every turn.

| Command | Tools | Cost per turn |
|---|---|---|
| `npx lynkeus mcp` | The 43 core tools | About 14,600 tokens |
| `npx lynkeus mcp --full` | All 70 commands | About 17,800 tokens |

Start with the core. Add `--full` for an agent whose job is snapshots or measuring performance.

### The core tools

| Tool | What it does |
|---|---|
| `status` | What the project has of Lynkeus and what is missing, each with its fix, and whether an app is attached. |
| `setup` | Connects the app in one call: `init`, the device, Metro, the development build, the launch, the wait until it attaches, `status`. A line per step; logs in `.lynkeus/runs/setup`. |
| `setup_guide` | What is left to set up, step by step: what the project shows, what to ask you, the options with their cost and what proves each step. |
| `init` | Installs the agent, mounts it from the app's entry, makes the project's token. |
| `headless_init` | Prepares the app to run in Node with no simulator. An Expo Router app works too. |
| `headless_doctor` | Lists the native modules the app uses that nothing mocks yet, and can write stubs for them. |
| `fastsim_install` | Installs Lynkeus FastSim for a platform (`ios` or `android`), for organizations Lynkeus has enabled it for. See [Run cases on Lynkeus FastSim](/guides/fastsim/). |
| `fastsim_start`, `fastsim_stop` | Start a Lynkeus FastSim host on a bundle and attach the server to it, so `screen`, `press` and `type` explore the app on FastSim before a case is written; stop it again. |
| `case_init` | Writes an example case and the reference of the format. |
| `case_run` | Runs cases, one at a time or side by side. A passing case is one line; a failure comes back with its step, its screen and the reason (`verbose` for all of it). With `on: targets` and `brief`, a suite on several targets answers only the cases that did not pass, each with the first lines of the screen it failed on, and each target's count. |
| `evidence` | Runs cases with a frame per step, a film per case and `report.html`, and answers only the report's path, each case's result per target and the frames that look wrong (an action that changed nothing on screen, a system view in front). |
| `case_status` | Where a run is: cases done, what each job runs and in which section, the time left. |
| `case_stop` | Stops a run that is going, with the hosts it started. |
| `case_here` | Drafts a case from the screen the app shows now, with checks that pass as it is. |
| `case_new` | Drafts a case for a screen: the way there (an existing case's, when one reaches it), the setup to pick from, the checks left to write. |
| `case_coverage` | Which screens the cases reach, which none does, which a case names that the app no longer has, and steps several cases repeat that belong in a macro. When coverage is low, it ends with the screens to cover next, cheapest first. Asked to cover an app, an agent alternates it with writing cases until only screens that need data it cannot produce are left. |
| `ci_setup` | Proposes how CI runs the cases on each pull request and, once you agree, writes the GitHub workflow that posts one comment with the results. See [Running on CI](/guides/ci/#let-ci-setup-write-the-workflow). |
| `guide` with `capabilities` | What Lynkeus can do, with which tool and what it needs, for when you ask "can it…?". |
| `smoke` | Opens every screen that takes no params and says which have problems. |
| `record` | Watches you use the app on a Simulator, an emulator or Lynkeus FastSim whose kit traces touches (`start`, then `stop`) and drafts a case from what you did. |
| `case_impact` | The cases a branch's changes reach, to run only those. |
| `reports` | Sets up pushing runs to lynkeus.io (`setup`: the config and an empty key file you paste the key into), pushes a run folder, and reads the project's reports (`list`, `history`, `flaky`). The key never passes through the agent. See [Reports](/guides/reports/#with-an-ai-agent). |
| `report_html` | Writes a run's `report.html` again, with the frames inside the page if asked. |
| `cloud` | Asks lynkeus.io for trends across the project's pushed runs, or for one report. |
| `fixtures_describe` | What the project's fixtures server can prepare and read, with each command's parameters. |
| `fixtures_check` | Whether the fixtures server keeps the fixtures protocol. |
| `screen` | The route, the navigator path and every element on screen. |
| `press` | A finger on an element. |
| `type` | Types into the focused input, or taps a target first. |
| `swipe` | Drags a finger across the screen or on an element. |
| `back` | Closes what is open on top, or goes back one screen. |
| `wait` | Waits until a route or element appears, or leaves. |
| `why` | Says why the last step failed. |
| `call` | Runs a command the app registered with `qa.register`. |
| `mock` | Answers a request in place of the server, changes its answer or holds it. |
| `os_deeplink` | Opens a URL in the app, as the operating system would hand it over. |
| `os_notification`, `os_appstate`, `os_language` | Open the app from a notification, send it to the background and back, change its language. |
| `map_show` | For one or several screens, read from source: the testIDs, where each control leads, what enables or shows it, and what opens the screen. |
| `map_plan` | Directions from one route to another: which buttons to press, screen by screen. |
| `crawl` | Presses the controls on the current screen and records where each one leads. Short by default: one level, 12 presses. |
| `guide` | One section of the [Lynkeus skill](#the-lynkeus-skill), or a topic's list of sections, for a client that does not load skills. |

A tool takes its command's arguments and most of its flags. A few that a model rarely needs, such as `--nth` and `--hold` on `press`, are left out of the core tools to keep their definitions small. Tool names are the command names with spaces replaced by underscores.

When `lynkeus.config.json` sets `language` or `locale`, the server adds one more tool, `app_locale`, which tells the model the language and region the app is built for.

## Step 5: Let the map fill itself

`map_show`, `map_plan`, `case_new` and `case_coverage` answer from a map of the app, `.lynkeus/graph.json`. There is nothing to build by hand. The first tool that needs the map reads the app's source and writes it. After that, any tool that needs it checks whether a source file changed since, and reads the source again when one did. The check only looks at file dates, so it costs milliseconds.

Reading the source gives every route, the testIDs each screen is likely to have, and the navigations the code makes. Some ways between screens only show up when someone taps through the app. Lynkeus collects those as it goes. Every `press` the agent makes and every press in a `case_run` that lands on another screen, or opens or closes a sheet, is saved as a step `map_plan` can use next time. That costs the app no extra calls.

When `map_plan` or `case_new` still has no way to a screen, have the agent call `crawl` from the screen nearest to it. Over MCP a crawl stops after one level and 12 presses, and it answers in a few lines: the screens it found, the new steps it learned, and anything that went wrong. Calling it again carries on from where it stopped. Pass `max` or `depth` for a longer walk.

You can still run `npx lynkeus map build` in a terminal to see what was read from the source and what could not be.

## Step 6: Give the agent its instructions

The tools work without instructions. The agent works better, and cheaper, when its system prompt explains the following. Adapt this text to your client.

```md
You test a mobile app through the lynkeus tools.

Reading a screen
- `screen` prints a header (route, navigator path, the layer on top if any) and
  one line per element: index, kind, #testId, label, state.
- States: ~disabled (will not answer a touch), ~covered (something is drawn
  over it), ~inert (readable, not touchable).
- Elements that are not presented (another tab, the screen under a sheet) are
  left out and counted in the header. They cannot be touched.
- There are no coordinates. Point at controls by #testId. An icon inside a
  button is part of the button.

Moving around
- Call `map_show <route>` before exploring a screen: it lists its buttons and
  where they lead, without opening it.
- Call `map_plan` with `from` and `to` for directions between two routes.
- When rows repeat a control, scope the press: target `#like-button` with
  `in` set to a text of that row.
- For something further down a list, `wait` with `scroll`.
- When a field acts on the return key, `type` with `submit`.

When something fails
- Call `why` instead of reading the screen again. It says whether the target is
  covered, hidden behind a layer, disabled or not there (and the nearest
  match), and whether the session is gone, the backend failed, requests are
  still in flight, or a request answered 2xx and the app logged an error about
  its body.
```

Two points from that text deserve an explanation.

**Why `screen` and not `screen --json`.** An average screen reads in about 250 tokens in the text form. The JSON form is several times larger and carries nothing a model needs; it is for programs. With a sheet open, what the sheet covers is not in the listing at all.

**Why `why` and not `screen` after a failure.** Reading the screen again costs as much and says less. `why` reads the screen, the last requests and the trace as rules, and returns the conclusion. When a tool call fails over MCP, the error already carries that diagnosis.

## The Lynkeus skill

The instructions the server gives the model when it connects are short on purpose: a client reads them again with every call, so each extra line is paid for many times in a session. The rest of what an agent needs to write good cases is in the Lynkeus skill, which costs nothing until a task needs it. It covers the case format and how texts match, macros and `on:` blocks, `app.relaunch`, the targets and how to run cases side by side, evidence and how to share a run, CI, and runs that repeat exactly.

`lynkeus init` installs it in `.claude/skills/lynkeus` and says so in its output. Commit that folder, so everyone who works on the app has it. Claude Code and other clients that load Agent Skills keep only its one-line description in context until a task needs it.

The skill is cut into short sections, one file each, of a few hundred bytes to about 1.4 KB: `cases/mocks.md`, `targets/headless.md`, `troubleshooting/port.md`. `SKILL.md` lists them by topic, and both it and the server's instructions tell the model to read a section when the task reaches it, not up front. This matters because whatever enters the conversation is paid for again on every later call.

- `lynkeus init --no-skill` leaves it out, along with the subagents. `LYNKEUS_NO_SKILL=1` does the same for every `init`.
- `lynkeus skill install` brings the skill and the subagents to the version of the CLI you run. Lynkeus records what it wrote in `.lynkeus-skill.json` and `.claude/agents/.lynkeus-agents.json`. When you changed one of those files, it leaves that part alone and names the file. `--force` replaces it anyway.

A client that does not load skills reads the same text through the `guide` tool:

| Call | Answer |
|---|---|
| `guide` | The index: the cheap way to write a case and each topic's sections. |
| `guide` with `topic: "cases"` | That topic's sections, one line each: `mocks: Mocks: app.mock, errors, lost answers, loading states`. |
| `guide` with `topic: "cases"`, `section: "mocks"` | That section only. |

The topics are `cases`, `coverage` (covering a whole app, see [Covering a whole app](/guides/covering-an-app/)), `targets`, `evidence`, `ci`, `determinism` and `troubleshooting`. In a terminal, `npx lynkeus guide cases mocks` prints the same text.

### Subagents for routine work

Much of a session is routine: connecting the app, checking where cases can run, running the suite, collecting evidence. Next to the skill, `lynkeus init` installs two Claude Code subagents in `.claude/agents`:

| Subagent | What it does | Tools |
|---|---|---|
| `lynkeus-setup` | Runs `status`, `init`, the build and Metro until the app attaches, and reports where cases can run in a few lines. | The Lynkeus tools, Bash, Read |
| `lynkeus-runner` | Runs cases or the suite on the project's targets and returns totals and one line per failure. It does not edit cases or code. | The Lynkeus tools, Read |

Both set `model: sonnet` in their frontmatter, so the routine part runs on a smaller model than the one writing cases. The bigger saving is the context: build logs, screens and run output stay in the subagent, and the main conversation gets only the summary. Change the model or the tools in the files if you want; Lynkeus then leaves them alone.

Their tools are listed as `mcp__lynkeus__*`, which assumes you added the server under the name `lynkeus`, as in [Step 1](#step-1-connect-the-server). With another name, edit the `tools` line in both files.

A client loads files like these when a session starts, so subagents that `init` writes during a session are there only from the next one. Nothing depends on them: the server's instructions tell any client (Claude Code, Codex, Gemini, Kimi, Qwen or another) to prefer the one-call jobs (`setup`, `case_run` with `on: targets` and `brief`, `evidence`) to driving builds and devices through its shell, and, when it can run a task in a separate context, to hand that context the jobs and keep only their summaries. Each job's long output is in files the agent opens only when the answer points at one.

## A sample exchange

As an illustration, here is one way an agent with the core tools can carry out the task "turn on dark mode":

1. `map_plan` from the current route to `Settings.Main`, to get the presses.
2. `press` on `#settings-button`, then `wait` for `Settings.Main`.
3. `screen`, to read the options.
4. `press` on the `Dark` option.
5. `screen`, to confirm the selected state.

## The cycle for a pull request

An agent that reviews a branch can use Lynkeus to decide what to test, not only to run it.

1. `case_impact` with `base: main` crosses the screens the diff reaches with the screens each case covers. It answers the cases to run, and the reached screens no case covers yet.
2. Run those cases with `case_run`. For each failure, call `why`.
3. Fix the case when the app changed on purpose, or the code when it did not.
4. Write a case for each reached screen no case covers (`case_new` drafts one).
5. The pull request carries the fix, the cases and the screens the run recorded (`LYNKEUS_RECORD_SCREENS=1`), so the reviewer reads one diff.

## Reading reports from an AI client

`lynkeus mcp` lists reports, a case's history and flaky cases with its `reports` tool, with the project's key. There is also a separate server, for reading whole runs. The hosted service at lynkeus.io has its own MCP endpoint, which lets an AI client read your organization's runs, cases and what the backend did. It is read-only, and the client is signed in as you.

| Client | How to add it |
|---|---|
| Claude | Settings → Connectors → Add custom connector → `https://lynkeus.io/mcp` |
| Claude Code | `claude mcp add --transport http lynkeus https://lynkeus.io/mcp` |
| Cursor | `"mcpServers": { "lynkeus": { "url": "https://lynkeus.io/mcp" } }` |

Its tools are `list_runs`, `get_run`, `get_case`, `get_step`, `get_frame`, `case_history` and `flaky_cases`. `get_case` says what the case proves and expects, and for each step the analytics events it set off with the service each went to (the app's and the backend's told apart) and the requests the app sent. `get_step` has one step in full: every event with its properties, and every request with its headers and bodies and what came back, secrets already hidden. `get_frame` returns the screen a step left as an image, by default the step that failed, so the client can see what the app showed. A run keeps frames when it was made with `--screenshots`.

The first time, the client opens Lynkeus to ask for your approval and which organization it may read. You can disconnect it at any time under **Members**. See [Reports](/guides/reports/).

## How it works

The MCP server and the command line share one runtime. A tool call is turned back into the arguments of its command and executed the same way, so a tool behaves exactly as the command does in a terminal.

The server keeps one connection to the app, as `lynkeus session` does, so a tool call does not pay for a new process and a new connection each time. An iOS and an Android development build can both be attached to it, and `fastsim_start` adds a FastSim host on a port of its own, so every answer about the app starts with the app it came from: `[iOS Simulator]`, `[Android emulator]`, `[FastSim iOS]`, `[FastSim Android]` or `[headless]`.

Some commands are never served over MCP, in either size: `record` and the `report` commands, among others. They need a person or talk to the hosted service.

## Common problems

**The client shows no tools, or the server exits.** Run `npx lynkeus mcp` in the client's working directory by hand. It should start and wait. Check that the folder is the app's, or pass `--root`.

**Every tool call fails to attach.** The app is not running, is not a debug build, received an empty token (its log then says `lynkeus: the app passed a token and it is empty`), or has another token than the server: the one in `.lynkeus/token`, or `LYNKEUS_TOKEN` when the server's environment sets it. Call `status`: it says which piece is missing. After `init` made a token, the bundle needs Metro restarted with `--reset-cache` to carry it; `setup` starts Metro clean itself, and refuses to go on when a Metro it did not start was already running.

**`map_plan` has no directions.** The code does not show that way between the two screens. Call `crawl` from the starting screen, or from a screen close to the target, and ask again.

**The agent keeps calling `screen`.** Tell it, in its instructions, to call `why` after a failure and `map_show` before exploring.

**The agent presses a tab that is not listed.** A tab bar drawn by the operating system, not by React Native, has no elements to list. Have the agent use `--full` and the `nav` tool to change routes. See [Expo](/platforms/expo/).

## Next steps

- [Driving the app](/guides/driving-the-app/): the commands behind the tools.
- [Writing cases](/guides/writing-cases/): turn what the agent explored into a test that runs without it.
- [CLI reference](/reference/cli/): every command and flag.
