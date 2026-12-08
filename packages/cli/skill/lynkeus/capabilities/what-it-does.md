# What Lynkeus does, with which tool, what it needs

Reports follow your plan (https://lynkeus.io/pricing); Lynkeus enables FastSim per organization. Needs the app with lynkeus-agent (`setup`) on a Simulator or emulator, or no device with headless (`headless_init`); `status` says what is ready.

| To | Use | Needs |
|---|---|---|
| Write e2e cases | `case_new`, `case_here`, `case_init` | |
| Run them, read failures | `case_run`, `why` | |
| Explore the app | `screen`, `press`, `type`, `crawl`, `map_plan` | |
| Smoke screens; record taps as a case | `smoke`, `record` | record: Simulator or emulator |
| Evidence, offline report | `evidence`, `report_html` | film: device or FastSim |
| Share reports, history, flaky; trends | `reports`, `cloud` | a key; kept per plan |
| CI on pull requests, with a comment | `ci_setup` | GitHub Actions; others are told how |
| What a change reaches; coverage | `case_impact`, `case_coverage` | |
| Backend traces, analytics events | `case_run` with `traces`, `lynkeus events`, `lynkeus funnel check` | OpenTelemetry for traces |
| Fast, repeatable runs and frames | `fastsim_install`, `fastsim_start` | enabled per organization |
| Fake the outside | `mock`, `os_deeplink`, `os_notification`, `os_language`, `os_appstate`, `call` | |

Not covered: physical iPhones, Expo Go, non-React Native apps, load testing. Headless: no pixels, camera, push or WebView.
