# Cloud reports: setup, auto-push, reading

`reports` with `action: setup` (CLI `lynkeus reports setup`) writes `report` in lynkeus.config.json and an empty, git-ignored `.lynkeus/reports.env`. Ask the person which runs push by themselves (`push_on`: case-run, evidence, ci; default evidence,ci), then tell them to make a key at lynkeus.io (API keys) and paste it in that file. The key is theirs: never ask for it, read or print it, or open that file. `LYNKEUS_REPORTS_KEY` wins over the file (CI). `status` says whether the key works.

```json
"report": { "project": "shop", "push": { "caseRun": false, "evidence": true, "ci": true } }
```

`--push` / `--no-push` override one run. A failed upload leaves results and exit code; the answer says how to retry (`report push <dir>`): tell the person.

Reading: `reports` with `list`, `history` (`what`: case id), `flaky` (not on every plan); `push` (`what`: run dir). Trends in numbers: `cloud` with no tool lists the service's (pass_rate_trend, case_durations, flaky_trend, events_and_errors, usage); `tool` + `args` (JSON) calls one, this project unless `"project": ""`. Plans and billing are the person's, in their terminal.

What is new in a case (a lost event, a new error, a longer time, a changed screen), and what the team already knows: `cloud` with `tool: get_run` or `get_case`, `args: {"run": "<report link>"}`. `unconfirmed` means one run alone showed it: run the case again before calling it a change. Screens are compared only between runs with screenshots, from the third.
