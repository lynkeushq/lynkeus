# Reading a failure: verbose, why, looked, retries, flaky

- A failed case answers with its step, the error, the screen cut to what a check can name, and the requests that failed, never answered or were mocked. `--verbose` gives all of it. Never fail on purpose to see a screen: `app.dump` prints it mid-case and goes on.
- `why` reads screen, requests and trace as rules: after a missing text it names the closest text (or amount) on screen and, with uncommitted changes, the line that took it out; an error the app threw or sent to its crash SDK comes first. A refused request (4xx) that says why, in its body or in the error the app logged after it, is quoted before any guess. Accepted noise: `cases.knownNoise`. With nothing given it explains the last run's last failed case, lane named (`on` picks one); a session's agents share the MCP server, so pass `case` (the id) for your own. It always gives the step's cause and screen, even after `brief`.
- `this case changed since it last passed here` lists the steps edited since that pass: when the edit is what broke it, look there first.
- In `cases.jsonl` a failed `app.see` or `app.wait` keeps `looked`: every element and each scroll.
- A failed case runs once more before it counts as failed (`--once` turns that off). Flaky means runs of the same version of it disagree.
- `↺ … ran JavaScript older than <file>`: the app was relaunched first. `⚠ … runs JavaScript older than <file>. No case was run`: it still ran old code; check Metro, reload it.
