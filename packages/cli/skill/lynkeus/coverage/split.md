# Splitting an app among subagents

Whether to split is the person's choice.

- About one per 25-30 screens, once the lead has a passing case, the sign-in macro and the fixtures the area needs. Settle `build.env` first: changing it bundles every target again.
- If your client can start a subagent from the lead's own conversation, prefer it here. On an app of 160 screens, those started empty took four times the turns and twice the tokens.
- One that starts empty needs that written down: a passing case to copy, the macros and the screen each ends on, which fixture makes which state, the mocks used, the testIDs of tabs and shared sheets, the traps met.
- And the rules, which it does not inherit: walked screens only, data never blocks, never weaken a check, no global state outside `exclusive` cases, the config is the lead's, independent calls in one turn, `map_show` before source (it says what enables a button).
- Tell each to work in rounds: read what 5 to 8 cases need in one turn, write them together, run them in one `case_run`, fix all, run those again. On that app: 249 turns, against 812 one case at a time.
- `screen`, `press`, `wait` and `crawl` drive one app, shared by all: only the lead uses them. A subagent looks with `app.dump` in a case.
- It returns its cases, the screens walked, and each one left with what was tried. The lead re-runs its cases before counting them.
