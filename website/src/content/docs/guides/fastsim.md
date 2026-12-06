---
title: Run cases on Lynkeus FastSim
description: Run your cases on Lynkeus FastSim, which runs your app without Xcode's simulator or an Android emulator, and much faster.
---

Lynkeus FastSim runs your React Native app without Xcode's simulator or an Android emulator, and much faster than either. Lynkeus drives it exactly as it drives a simulator, so the same cases run on both. Use it when a suite takes too long on a simulator, or when you want many cases side by side.

## Access

Running FastSim on your own machines is not self-serve. Lynkeus enables it for specific organizations on request: write to [admin@lynkeus.io](mailto:admin@lynkeus.io). The headless host and the simulator or emulator cover the same cases without it.

Once your organization has access, FastSim needs to reach lynkeus.io, with either an API key in `LYNKEUS_CLOUD_KEY` or a sign-in saved by [`lynkeus login`](/reference/cli/#lynkeus-login). A script, CI or the MCP server never opens a browser, so give them a key.

## Install it

Install it once for each platform you test:

```bash
lynkeus fastsim install --platform ios
lynkeus fastsim install --platform android
```

At a terminal with no key and no saved sign-in, the install opens your browser to sign you in first. It prints the folder it installed into. On Windows, run Lynkeus inside WSL2. Intel Macs are not supported.

## Bundle the app and run cases

The app needs its dependencies installed and the Lynkeus agent mounted, as for a simulator. Then run cases:

```bash
npx lynkeus case run <cases> --on fastsim:ios
```

FastSim runs a bundle of the app, one per platform. The first run makes it in `.lynkeus/fastsim-ios` (or `fastsim-android`) with the `fastsim-bundle` command in the installed folder, which takes a minute or two, and says so. A bundle you made yourself anywhere one level under `.lynkeus` is found too, or pass its folder with `--bundle`. To make one by hand:

```bash
<FastSim folder>/bin/fastsim-bundle . .lynkeus/fastsim-ios ios
```

Start Lynkeus (or the MCP server) in a shell that has the environment your development build uses, such as `EXPO_PUBLIC_` variables, the backend's address and the project's Lynkeus token. They are written into the bundle.

Lynkeus starts one FastSim host per case, waits for the app to attach and stops the host when the case ends. `--jobs <n>` runs `n` cases side by side. The run's [launch facts](/reference/cli/#launch-facts) (`--seed`, `--locale`, `--time-zone`, `--epoch`) apply on FastSim too. No case inherits anything from the one before it: not its storage, its navigation or its module state. A host's log goes to `<bundle folder>/hosts/<port>.err`.

A run never tests old code: when a file the bundle is made from changed after it was made, `case run` bundles it again first and says so. A change to a file no bundle reads, such as `jest.config.js` or a case, does not.

The bundle is a release bundle, so `__DEV__` is false in it. The agent turns itself on anyway, but app code behind `if (__DEV__)` does not run. Register the app's commands (`reset`, a sign-in shortcut) with `qa.register` outside that check, as the [Agent API](/reference/agent-api/#qa) says.

## From an AI agent over MCP

The [MCP server](/guides/ai-agents/) has the same steps as tools. `fastsim_install` installs it, and `case_run` with `on` set to `fastsim:ios` or `fastsim:android` runs cases. To look around the app first, the agent calls `fastsim_start` (with `platform`, or a bundle folder, which it makes first when it holds no bundle yet); `screen`, `press` and `type` then drive the app on FastSim, and `fastsim_stop` ends it. Every answer about the app starts with the lane it came from, such as `[FastSim iOS]` or `[iOS Simulator]`.

## Limits

- JavaScript-only libraries, React Native's core components and the most common native libraries work.
- A native module FastSim does not support reads as absent, as on a phone without it. If your app reads constants from its own native modules while it loads, give them values in [`cases.nativeMocks`](/reference/configuration/).
- Native views such as maps, web views and camera previews take their place and size but show nothing.

Test each platform on its own: an iOS run tells you nothing about Android.

## Troubleshooting

**`declared but not startable here: fastsim:android`, though you installed it.** A shell and an MCP server started with different values of `XDG_CACHE_HOME` or `LYNKEUS_FASTSIM_DIR` read different installs. `lynkeus status` and the message name the folder they read: start both with the same values.

**`its app's agent stayed off, as the bundle carries no Lynkeus token`.** The bundle was made without the project's token. Bundle it again with `EXPO_PUBLIC_LYNKEUS_TOKEN="$(cat .lynkeus/token)"` in front of `fastsim-bundle`, or let `case run` bundle it.

**`status` shows FastSim as not yet seen running this app.** `status` marks FastSim ready only once a case has passed on it. Run one case with `case run --on fastsim:ios <case>`. When the app never started, `status` quotes the error from the host's log.

**`the FastSim bundle at ... is older than ...`, followed by a `fastsim-bundle` command.** The app's code changed and Lynkeus could not bundle it again. Run the command it prints, fix what it reports, and run the cases again.

**`Unknown method <name> (this is a release bundle, __DEV__ is false, ...)`.** The app registers that command inside `if (__DEV__)`. Move the `qa.register` call out of the check.

**`[FastSim: X.getConstants() answered nothing …]` … `"main" has not been registered`.** The app read a constant of its native module `X` while it loaded, and FastSim had no value for it. The message names the package and the constants. Give them a value in `cases.nativeMocks`, for example `"DeviceInfo.model": { "value": "Pixel 8" }`, and run again.

**`nativeMocks not in place when the app read them on Lynkeus FastSim`.** `cases.nativeMocks` sets those keys, yet the app read them before they took effect. That happens with a value read while the bundle's modules load, such as a config library that calls `getConfig()` at import. Lynkeus hands every FastSim host the mocks in its environment when the host starts (`case run`, `ci` and `fastsim start` alike), but the FastSim kit 2026.11.27 and older applies them only after the first module has run. Install a newer kit with `lynkeus fastsim install --platform <ios|android>` and run again.

**`A step only the person can do: run lynkeus login in a terminal ...`** (exit code 2). There is no key and no valid sign-in, and nobody at a terminal to sign in. Run `lynkeus login` yourself, or set `LYNKEUS_CLOUD_KEY`.

**The service refuses the key, the sign-in or the organization.** The organization you reached does not have FastSim enabled, or the key was not made for it. The refusal names that organization and the credential that reached it, so check both before anything else:

- A `lynkeus login` sign-in is tied to the one organization you picked in the browser. If you belong to several, the message lists the others that have FastSim: run `lynkeus login` again and pick one of those.
- `LYNKEUS_CLOUD_KEY`, and on lynkeus.io also `LYNKEUS_REPORTS_KEY`, win over your sign-in. A reports key of another organization, set in `mise.local.toml` or your shell, is a common way to end up in the wrong one. The message says so; run the command with that variable unset (`env -u LYNKEUS_REPORTS_KEY lynkeus fastsim install …`), or set `LYNKEUS_CLOUD_KEY` to a key of the right organization made with "May download Lynkeus FastSim".

If none of your organizations has FastSim, write to [admin@lynkeus.io](mailto:admin@lynkeus.io).
