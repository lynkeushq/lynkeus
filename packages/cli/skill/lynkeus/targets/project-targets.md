# Where a case must pass: cases.targets and --on targets

The project decides, once, in `lynkeus.config.json`:

```json
"cases": { "targets": ["fastsim:ios", "fastsim:android"] }
```

Targets: `headless`, `fastsim:ios`, `fastsim:android`, `ios` (the app on the iOS Simulator or an iPhone), `android` (the app on the Android emulator or a phone). A case that needs something else (a device-only feature) says so in its frontmatter: `targets: [ios]`. FastSim runs a release bundle (`__DEV__` false), headless runs with `__DEV__` true: a sheet the app shows only in a development build (a test sign-in) passes on headless and is never drawn on FastSim, and that failure's reasons name the `__DEV__` check. Such a case takes `targets: [headless]`, unless the check also accepts a build value (`__DEV__ || process.env.QA_BUILD === '1'`): then the reasons say so, and `build.env` in `lynkeus.config.json` (`{ "QA_BUILD": "1" }`) makes the FastSim bundle show it. With none declared, ask the person which matter (`status` and `init` propose a value), then write it: `init --targets proposed` or a list.

```sh
npx lynkeus case run cases/sign-out.md --on targets   # each case on its declared targets, at once
```

One line per case per target. A declared target this machine cannot run on is named with why and the check is incomplete (the run fails): never call such a case done. Do not run other targets to be thorough.
