# Splitting an app among subagents

Whether and how to split is the person's choice.

- Few, about one per 25-30 screens, and only once the lead has a passing case, the sign-in macro and the fixtures the area needs. Settle `build.env` first: changing it bundles every target again.
- If your client can start a subagent from the lead's own conversation, prefer it here. On an app of 160 screens, those started empty took four times the turns and twice the tokens or more.
- One that starts empty needs that written down: a passing case to copy, the macros and the screen each ends on, which fixture makes which state, the mocks used, the testIDs of tabs and shared sheets, the traps met.
- And the rules, which it does not inherit: walked screens only, data never blocks, never weaken a check, no global state outside `exclusive` cases, the config is the lead's, independent calls in one turn, `map_show` before source (it says what enables a button).
- Tell each to work in rounds: read what 5 to 8 cases need in one turn, write them together, run them in one `case_run`, fix every failure, run those again. On that app this took 249 turns; one case at a time, 812 for the same coverage.
- It returns the cases written, the screens walked, and each screen left with what was tried.
- The lead re-runs every subagent's cases on the targets before counting them.
