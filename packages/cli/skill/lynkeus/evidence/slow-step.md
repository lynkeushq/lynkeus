# A slow step: where its time went

Each step in `cases.jsonl` has `phases`: its `ms` by what it waited on (`marks`, `target` for its target to be listed and clear, `action` for the command with the agent's wait for the target to hold still, `settle` for the app to go quiet, `wait`, `look`, `events`, `relaunch` for `app.relaunch`), a macro's steps summed. The console writes them after any step of 500 ms or more (`548ms: target 66 · action 420 · settle 62`). Read them before guessing where time went. A step that spends over 3 s in `target` is named in the case's warnings, passed or not. A point (`app.press: "390,450"`) is pressed at once, and a step's `timeoutMs` bounds every wait for its target.

`evidence` runs one case at a time unless `jobs` (with `on` or `host`). Its frames and film load the host: a wait that barely passes in `case_run` can fail there. Give the step room; it is not the app.
