# What Lynkeus does, with which tool, what it needs

Reports follow your plan (lynkeus.io/pricing). Needs the app with lynkeus-agent (`setup`) on a Simulator or emulator, or no device with headless (`headless_init`); `status` says what is ready.

| To | Use | Needs |
|---|---|---|
| Set up backend, data, login | `setup_guide` | |
| Write e2e cases | `case_new`, `case_here`, `case_init` | |
| Run them, read failures | `case_run`, `why` | |
| Explore the app | `screen`, `press`, `type`, `crawl`, `map_plan` | |
| Open all screens; record taps | `smoke`, `record` | |
| Evidence, offline report | `evidence`, `report_html` | film: device or FastSim |
| Share reports, trends | `reports`, `cloud` | a key; kept per plan |
| CI on pull requests | `ci_setup` | GitHub Actions; others are told how |
| What a change reaches; coverage | `case_impact`, `case_coverage` | |
| Backend traces, analytics events | `case_run` with `traces`, `lynkeus events`, `lynkeus funnel check` | OpenTelemetry for traces |
| Fast runs; show a state | `fastsim_install`, `fastsim_start`, `steps`, `case_close` | enabled per organization |
| Fake things | `mock`, `os_deeplink`, `os_notification`, `os_language`, `os_appstate`, `call`; steps `app.clock`, `app.biometrics`, `app.scan`, `app.gallery` | |

Not covered: physical iPhones, Expo Go, non-React Native apps, load tests. Headless: no pixels, camera or WebView page.
