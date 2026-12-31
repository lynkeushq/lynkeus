# Keeping evidence: --out, frames, film, traces, --push

A run keeps evidence only with `--out <dir>`: `run.json` (the run, launch facts, totals), `cases.jsonl` (one line per attempt, every step) and `report.html` beside them.

| In the report | How |
|---|---|
| A frame after each step | `--out <dir> --screenshots` (AVIF, ≤804 px; `--frames png` only to compare pixels); a failed step keeps one anyway |
| Film of each case | `--out <dir> --video`: FastSim, a Simulator (`simctl recordVideo`) or an emulator (`screenrecord`); headless has none. `--video-touches`: the hosted report marks taps and swipes on it. |
| Requests with headers and bodies, the app's console and errors | `--out` |
| The app's analytics events | `--out` (the SDKs the agent wraps, and any SDK written in JavaScript) |
| What the backend did for each step | `--traces`: point the backend's `OTEL_EXPORTER_OTLP_ENDPOINT` at `http://localhost:4318` |
| A link to share | `--push` with a reports key, or by itself ([reports](reports.md)) |

In one call: `evidence` (report path, results, frames that look wrong, and a small `<case>/contact.jpg` per case: read that, not the frames, and build no sheet of your own). By hand: `case run --out <dir> --screenshots --video --traces` (`--push`). The run warns about evidence it could not keep (a broken or missing film, no analytics); `evidence` fails without a film: tell the person.
