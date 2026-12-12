# Headless: stuck on the splash, or an env change has no effect

- Never leaves the splash: a native module nobody mocks (`headless doctor`, `--fix` writes stubs), or a backend on `localhost` that Node reads as IPv6 (use `127.0.0.1`). A jest error you do not know: `headless doctor --explain "<first line>"`.
- A 417/426 after launch (FastSim or headless): the failure names the version values the host guessed and the `nativeMocks` entry to set; ask the person for the real version. On headless alone, with `nativeMocks` setting the version: the app's jest unit-test mock (`__mocks__/<package>`, or a `moduleNameMapper` entry to a mock) answered instead. The host takes those back for modules `nativeMocks` sets and says so at start; `headless doctor` lists them, and a ⚠ one needs a mock in the headless entry.
- Third-party hosts are refused as offline (`TypeError: Network request failed: … is off (networkHosts)`), so SDKs that handle no network go on.
- An environment variable change has no effect: Babel inlined the old value; remove `.lynkeus/jest-cache/`.
