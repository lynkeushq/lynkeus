# app.relaunch: start the app fresh

Starts the app again as a fresh case finds it: terminated and launched on a Simulator or emulator, a host the run started is started again, any other host mounts the app again. Storage (MMKV, AsyncStorage, keychain) survives, except a headless host started again, or Lynkeus FastSim without `keep-storage` (the run says so). The case's mocks stay: a new process starts with them (a phone gets them once it is up: a request it sends as it starts may go first). A case that starts under a view the app did not draw (a system prompt the case before left) is relaunched before its first step, and its result says so. An app left inactive by a prompt another process draws fails the case: answer it on the device.

No relaunch needed for what `setup` changed on FastSim or a headless host per case: the app starts after its first fixtures, `exec` and `assert` (up to the first `app.*`, macro or `on:`). A device's app already runs: relaunch it there.

A session an SDK restores from the keychain at start: mock its requests, then `app.call: { command: keychain, params: { set: { <service>: <password> } } }` (the service the app passes to `getGenericPassword`, `null` removes) and `app.relaunch`. Headless and FastSim kits that list it; `unsupported` on a device. Hold a request that must wait for a later step (`hold: true`, `times: 1`, later `release: true`).
