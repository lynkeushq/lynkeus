# app.relaunch: start the app fresh

Starts the app again as a fresh case finds it: terminated and launched on a Simulator or emulator, a host the run started is started again, any other host mounts the app again. Storage (MMKV, AsyncStorage, keychain) survives, except a headless host started again. The case's mocks go; set them after. A case that starts under a view the app did not draw (a system prompt the case before left) is relaunched before its first step, and its result says so. An app left inactive by a prompt another process draws fails the case: answer it on the device.
