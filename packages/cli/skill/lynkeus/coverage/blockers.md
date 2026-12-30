# What truly blocks a screen, and what does not

Real blockers, only after the way in was tried:
- Hardware nothing answers: a live camera picture, NFC.
- A native system sheet the app hands control to: a wallet, the OS share sheet, a platform sign-in, a device's photo picker.
- A screen no person can reach: `case_coverage` already leaves dead and dev-only routes out and lists them; `cases.coverage.exclude` takes others with a reason.

Not blockers:
- Test data, a missing fixture, a flag, a campaign or promotion, a country, a balance, a status: build it (the `data` section).
- No known way: `map_plan` from a walked screen, then `crawl` from the nearest one.
- Hosts answer image pickers (`app.gallery: { uri: <file> }`), Face ID (`app.biometrics: { available: FaceID, next: success }`) and, on headless, QR scanners (`app.scan: <value>`).
- A screen opened only by a push or a link: `app.notification`, `app.deeplink`.
- What follows a WebView's page: `app.call: { command: webview, params: { action: message, data } }` (or `navigate`, `url`).
- The screen after a blocker: mock the blocker's answer and continue.
- A backend error: report it, mock past it.
- A screen waiting for a WebSocket push: make the backend send it (a fixture that changes the record) or mock the request the screen makes after it.

Before calling a screen blocked, write what was tried and the exact answer.
