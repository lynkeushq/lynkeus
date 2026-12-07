# Reading a failure: verbose, why, looked, retries, flaky

- A failed case answers with its step, the error, the screen at the failure cut to what a check can name, and the requests that failed, never answered or were mocked. `--verbose` gives all of it.
- `why` reads the screen, the requests and the trace as rules and says why the last step failed; after a missing text it names the closest text on screen and, with uncommitted changes, the line that took it out. With nothing given it explains the last run's last failed case on its lane (FastSim, headless, device), named; `on` picks a lane. An error the app threw or sent to its crash SDK comes before unrelated 4xx responses; read it first.
- `this case changed since it last passed here` lists the steps edited since that pass: when the edit is what broke it, look there first.
- In `cases.jsonl` a failed `app.see` or `app.wait` keeps a `looked` object: every element at the failure and each scroll it made.
- A failed case runs once more before it counts as failed (`--once` turns that off). A case is flaky only when runs of the same version of it disagree.
- `↺ … ran JavaScript older than <file>`: the app was relaunched before the first case. `⚠ … runs JavaScript older than <file>. No case was run`: even then it ran old code; check Metro and reload it.
