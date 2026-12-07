# Native values the host does not know

On FastSim and headless, each run says in one line which native constants the app read that the host could not answer (FastSim answers a constant as true, headless as undefined); `verbose` lists each as `Module.name` with a `nativeMocks` snippet whose value is `null`. A member the app read and never called, which the library's TurboModule spec declares a method, is left out: nothing is wrong with it. The same list is `nativeValues` in the run's `run.json`. FastSim also lists the expo-application constants it answers with placeholders (`com.example.app`, `App`); it says when it ignores nativeMocks for them (then such a check passes only on a device or headless).

Find the real value in the library's native code under `node_modules` (`constantsToExport`, the iOS or Android source that defines it), then put `{ "value": … }`, `{ "ios": …, "android": … }` or `{ "absent": true }` in `cases.nativeMocks` and run again. Tell the person: it is their call.

Own restart module: `"AppRestart.restart": { "restart": true }` restarts its JS on FastSim, storage kept (DevSettings.reload, react-native-restart, expo-updates need no entry).

A value also answers the module's `getConstants()`. A call is `{ "result": … }`, a Promise of it; one returning its value directly takes `"sync": true` (set from the TurboModule spec when it can, always for getConstants).
