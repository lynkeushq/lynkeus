# Splitting an app among subagents

Whether to split is the person's choice.

- About one per 25-30 screens, fewer where flows are long or vary by country or provider: the last to end sets the time. Split an area still going once others end.
- First the lead has a passing case, the sign-in macro, `build.env`, and shared data settled: a reset of routes or prices later breaks cases that passed.
- If your client can start a subagent from the lead's own conversation, prefer it here: started empty, on an app of 160 screens they took twice the tokens.
- One that starts empty needs that written down: a passing case, the macros and the screen each ends on, the fixtures and mocks for each state, the testIDs of tabs and shared sheets, the traps met.
- And the rules: walked screens only, data never blocks, never weaken a check, no global state outside `exclusive` cases, the config is the lead's, `map_show` before source.
- Tell each to work in rounds: read what 5 to 8 cases need in one turn, write them together, run them in one `case_run`, fix all, run only the failed again. `jobs` 1 or 2 while others run, up to the cores once alone.
- `screen`, `press`, `wait` and `crawl` drive one app, shared by all: only the lead uses them. A subagent looks with `app.dump` in a case.
- It returns its cases, the screens walked, and each one left with what was tried. The lead re-runs its cases before counting them.
