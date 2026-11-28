# What Lynkeus does, with which tool, what it needs

Free except Lynkeus FastSim and cloud reports past the Free plan. Needs the app with lynkeus-agent (`setup`) on a Simulator or emulator, or no device at all with headless (`headless_init`); `status` says what is ready.

| To | Use | Needs |
|---|---|---|
| Write e2e cases | `case_new`, `case_here`, `case_init` | |
| Run them, read failures | `case_run`, `why` | |
| Explore the app | `screen`, `press`, `type`, `crawl`, `map_plan` | |
| Smoke every screen; a person's taps into a case | `smoke`, `record` | record: Simulator or emulator |
| Evidence, offline report | `evidence`, `report_html` | film: device or FastSim |
| Share reports, history, flaky | `reports` | a key. Free: 1 project, frames 7 days. Team: films, 90 days, flaky |
| CI on pull requests, with a comment | `ci_setup` | GitHub Actions; others are told how |
| What a change reaches; coverage | `case_impact`, `case_coverage` | |
| Backend traces, analytics events | `case_run` with `traces`, `lynkeus events`, `lynkeus funnel check` | OpenTelemetry for traces |
| Fast, repeatable runs and frames | `fastsim_install`, `fastsim_start` | Team plan |
| Fake the outside | `mock`, `os_deeplink`, `os_language`, `call` | |

Not yet: physical iPhones, Expo Go, apps not made with React Native, load testing. Headless draws no pixels and has no camera, push or WebView content.
