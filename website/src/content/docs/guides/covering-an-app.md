---
title: Covering a whole app
description: How to prompt an AI client to cover every screen of an app with cases, build the data each screen needs, and keep the session affordable.
---

Lynkeus gives an AI client the facts it needs to cover an app: the list of screens, which ones the cases already walk to, the presses that lead to each, and the backend states that hide some of them. Deciding what to cover, and building the data that makes each screen appear, is the AI's work. How well it does it depends mostly on the prompt.

This guide collects what we learned from long, unattended sessions in which an AI client covered real apps from zero: the prompt that works, the loop around the screen list, the rules for data, what really blocks a screen, checks that verify something, and how to keep the cost down. It applies to any MCP client: Claude Code, Codex, Cursor or another.

## Before you start

- Lynkeus connected to your app, and its MCP server added to your client. See [AI agents](/guides/ai-agents/).
- A way to create test data: a [fixtures server](/guides/fixtures/) with commands that create users and put them in a state. Without one, the AI can still mock responses, but fixtures make cases closer to real use.
- The project's targets in `cases.targets`, so the AI knows where a case must pass.

## The prompt

Paste this into your client and fill in the brackets. Every line is there because a session without it went wrong in a measurable way.

```text
Cover [app name] with Lynkeus end-to-end cases, using the lynkeus MCP tools.

Context
- The app: [what it does and for whom]. Main areas: [sign-in, home,
  payments, profile, settings, notifications, ...].
- Test data: [the fixtures server or commands; how a test user signs in].
- Backend: [local or test URL]. Never production.
- Targets: [the project's cases.targets]. Cases go in [folder].
- Existing tests: [path]. Read them first. They are a floor, not the target.
- Time: [budget]. Do not stop early to save time.

Goal
- Every screen a user can reach is walked by a passing case. Read
  `guide coverage` first.
- Only walked screens count: reached by a press, typing, a swipe or back.
  Use app.nav only to start a flow, never to reach the screen under test.
- Call case_coverage every 15 minutes and write the walked figure and the
  time in your notes.

Rules
1. For each uncovered screen: case_new; map_plan from the nearest walked
   screen; crawl from there when no path is known. Read the app's source
   only to learn what shows or hides a screen.
2. Data never blocks a screen. When data shows or hides it (a flag, a
   promotion, a balance, a country, a status), build that context in the
   case: a fixture that sets or clears the state, an app.mock of the
   response, or another user or country. Say which in the case's
   description. If no fixture exists, mock it and note the missing fixture.
3. Only hardware (camera, sensors), native system sheets and third-party
   web pages are blockers. Before calling a screen blocked, write what you
   tried and the exact answer.
4. Every check must be able to fail. Check results on screen and, when
   state changes, in the backend. Never weaken a check; report app bugs
   with the exact error and a re-run that confirms them.
5. A case that changes state every case sees is exclusive: true and puts
   it back in teardown.
6. A case is done when it passes on the targets twice.

[Optional] Split the app by area among subagents on [a cheaper model],
each with a short brief: its area and folder, these rules, and what to
return. Re-run their cases yourself before counting them.

At the end, report: the walked figure, a table of the cases, every screen
left with what was tried, and the app bugs found.
```

Adapt the areas, the data line and the time to your app. Keep the goal and the rules: they are the part that moves the figure.

## The screen list

`case_coverage` is the AI's to-do list. It reads the app's route graph, crosses it with the cases and their last passing runs, and answers:

- **Walked**: screens a case reaches the way a person does, after a press, a swipe, typing, back, the app starting or a sign-in macro. This is the headline figure.
- **Jumped to**: screens cases reach only as the target of `app.nav`. That proves the screen renders, not that a person can get there, so it is counted apart.
- **Untouched**: screens no case reaches yet, cheapest first, grouped under the walked screen they are closest to, with the presses that lead there.
- **Unreachable**: dead routes and screens only a development build or the dev menu opens. They are left out of the figure and listed with the evidence. [`cases.coverage`](/reference/configuration/#casescoverage) counts one back or leaves another out, with a reason.
- **Behind a backend state**: for a screen hidden by data, the request that came back empty or failed, and the fixtures whose descriptions match.

The loop the AI runs, one screen at a time:

1. `case_coverage`, then pick the cheapest untouched screen.
2. `case_new` with that screen: a draft with the way there (an existing case's steps when one reaches it), the fixtures to pick from and the checks left to write.
3. No way in the draft: `map_plan` from the nearest walked screen. No path in the map: `crawl` from that screen. A crawl that starts signed out sees only the first screens, so set [`crawl.login`](/reference/configuration/#smoke-and-crawl) to the macro that signs in.
4. Drive the app only for what the draft could not know, write the case, and run it on the targets.
5. Back to `case_coverage`.

Writing the figure down every 15 minutes is not bureaucracy. A session that tracks it keeps going down the list; one that does not tends to stop when the main flows pass, well short of what it could reach.

## A test-data tool is what covers an app

How much of an app an AI can cover depends less on the AI than on how fast it can put the backend in the state a screen needs. In our sessions on a large app, almost every screen left uncovered was a state the team's test-data tool could not create yet (a full membership plan, a withdrawal that asks for a face check, a payout capability for one country); each command added to the tool turned those screens into ordinary cases.

So before asking an AI to cover an app, give it a tool that talks to the backend and builds any state in seconds. Two shapes work:

- **Commands against a local or development backend**: scripts that use the backend's own code (its models and services, not raw inserts) to create users and set states.
- **A test-only endpoint on a development or staging backend** that does the same over HTTP. It runs the same code as production, is switched on by configuration only outside production, and needs its own credentials.

Either one plugs into Lynkeus as a [fixtures server](/guides/fixtures/). What makes it good:

- **One command per state the app can show, and one to clear it.** A screen hidden while a promotion is on needs the promotion off.
- **The real code paths.** A state written the way a user's actions would write it is what the app sees in production; a row inserted by hand often is not.
- **Fast**: a few seconds a command, so a case can build its own context every run.
- **Answers that cases reuse**: the ids created, and what a teardown needs to put shared state back.
- **Third parties answered locally**: payments, identity checks, payouts and their webhooks get sandbox answers the tool can approve or reject.
- **It describes itself** (`lynkeus.describe`), so the AI finds the command for a state by a word of it.

When the tool lacks a state, the AI mocks the response in that case and lists the missing command. That list is the tool's to-do list.

## Data never blocks a screen

Most screens an AI calls blocked are hidden by data, not by anything it cannot do. In our sessions the commonest mistake was a screen shown only when no promotion is active, while the test backend had one running for every user: the AI reported the screen as unreachable instead of turning the promotion off for that case.

When data shows or hides a screen, the case builds the context that shows it. There are three ways, in this order:

1. **A fixture that sets or clears the state**, in the case's `setup`. Clearing matters as much as setting: a campaign, a pending task or a full balance can hide a screen as easily as a missing one. `fixtures_describe` with a word of the state finds the command.
2. **A mock of the response.** `app.mock` with `patch` changes one field of a real answer (a capability, a flag, an empty list) and lets the rest through. A whole answer or an error status reaches screens shown only on failure. See [Mocked answers](/reference/case-format/#mocked-answers).
3. **Another user, country or locale** whose data shows the screen.

```yaml
setup:
  - create_user: { as: u, country: "US" }
  - clear_promotions: {}
steps:
  - app.mock: { route: "GET /api/me", patch: { features: { new_card: true } } }
```

Three habits keep these cases honest:

- The case's `description` says which context it builds and why. A mocked request is marked `(mocked)` in the evidence, so nobody mistakes it for the backend's answer.
- When the fixtures server has no command for a state, the case mocks it and the AI notes the missing command. That list is useful to whoever owns the test data.
- A state every case sees, such as a global flag or a banner for all users, goes in a case with `exclusive: true` that restores it in `teardown`. Shared state is a reason to run the case alone, not to skip the screen.

A backend error on the way to a screen is a finding: the AI reports it with the request and its answer, then mocks past it to reach the screens behind it, and says so.

## What really blocks a screen

Only a few things do, and only after the way in was tried:

| Blocks | Does not block |
|---|---|
| Hardware: camera, QR scanner, biometric sensor, NFC | Test data, a missing fixture, a flag, a promotion, a country, a status |
| A native system sheet the app hands control to: a wallet, the photo picker, the share sheet, a platform sign-in | No known path: use `map_plan`, then `crawl` |
| A third-party web page, or a WebView the target cannot show | A screen opened by a push or a link: `app.notification` or `app.deeplink`, then walk on |
| A screen no person can reach (Lynkeus already leaves those out) | A backend error: report it and mock past it |

Ask the AI to quote what it tried for every screen it leaves: the fixture search, the mock, the plan, and the exact answer. A reason without a quote is usually a screen that could have been reached.

## Checks that verify something

A case that passes proves something only if its checks can fail. Our sessions found checks that looked strict and checked nothing, so ask for these habits:

- **Break each new kind of check once.** Change the expected text or value, run the case, see it fail, put it back.
- **Check the result, not just the screen.** The text or amount the action produced, and, when the action changed something, the backend with [`assert`](/guides/fixtures/#assert-on-the-backend).
- **Wait for what a press opens.** A press on a screen that is still loading can do nothing; Lynkeus warns when a press changed nothing, and the fix is to wait for what the screen loads before pressing.
- **Treat pagers and carousels with care.** Ones that turn on their own were the main source of flaky cases: wait for idle, swipe with explicit `from` and `to` points or press the page indicator, then wait for the page's own control.
- **Never weaken a check to pass.** An app bug keeps its case failing and gets reported with the exact error and a re-run that confirms it. A failure seen once is "not verified" until it repeats.

See [Flaky tests](/guides/flaky-tests/) for what a retry tells you.

## Splitting the work and keeping the cost down

The model your client runs and how it splits the work are your choice. What we measured:

- **Context is the bill.** Every token in the conversation is read again on each call, so in a long coverage session cache reads were about 80 % of the cost. Keep the lead's context short: screens as text (`screen`, not screenshots), one-call jobs with `brief`, `why` after a failure instead of reading logs.
- **Fork by area, with short briefs.** Give each subagent or fork a fresh context and a brief of a few lines: its area and folder, the rules from the prompt, and what to return (cases written, screens walked, each screen left with what was tried). Forks do not inherit rules you did not write down: in one session a fork read backend code it had been told to leave alone, because the rule was in the lead's instructions and not in its brief.
- **Use a cheaper model for walking screens.** Walking flows, writing plain cases and running suites work well on a smaller model. Building data context and diagnosing failures gain from a stronger one. `lynkeus init` installs `lynkeus-runner` and `lynkeus-setup` subagents on a smaller model for Claude Code.
- **Keep forks off shared state.** Forks that change global data, or edit the project's config, break each other's cases. The brief should forbid both outside `exclusive` cases.
- **Re-run what forks wrote.** The lead runs every fork's cases on the targets before counting them.
- **Do not overload the machine.** More `jobs` than the machine has cores made runs slower, not faster.

## Next steps

- [AI agents](/guides/ai-agents/): connect the server and give the agent its instructions.
- [Writing cases](/guides/writing-cases/): the case format the AI writes.
- [Fixtures](/guides/fixtures/): the test data each screen needs.
