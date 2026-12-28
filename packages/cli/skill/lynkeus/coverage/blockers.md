# What truly blocks a screen, and what does not

Real blockers, and only these, after the way in was tried:
- Hardware: camera, QR scanner, biometric sensor, NFC.
- A native system sheet or picker the app hands control to: a wallet, the OS share sheet, a platform sign-in, the photo picker on a device.
- A screen no person can reach: `case_coverage` already leaves dead and dev-only routes out and lists them; `cases.coverage.exclude` takes others with a reason.

Not blockers:
- Test data, a missing fixture, a flag, a campaign or promotion, a country, a balance, a status: build it (the `data` section).
- No known way: `map_plan` from a walked screen, then `crawl` from the nearest one.
- react-native-image-picker on headless or FastSim: `app.gallery: { uri: <file> }` answers each pick.
- A screen opened only by a push or a link: `app.notification`, `app.deeplink`, then walk on from it.
- What follows a WebView's page: `app.call: { command: webview, params: { action: message, data } }` (or `navigate`, `url`).
- The screen after a blocker: mock the blocker's answer and continue.
- A backend error: report it, mock past it.
- A screen waiting for a WebSocket push: make the backend send it (a fixture that changes the record) or mock the request the screen makes after it.

Before calling a screen blocked, write what was tried (the fixture search, the mock, the plan) and the exact answer.
