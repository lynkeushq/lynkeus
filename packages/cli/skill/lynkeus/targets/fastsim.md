# FastSim: install, bundle, run, refusals

Optional, enabled by Lynkeus per organization; use it only when the person asks or the organization has it. `fastsim install --platform ios|android` needs the sign-in a member saved with `lynkeus login` in a terminal (you cannot: ask) or, in CI, `LYNKEUS_CLOUD_KEY`. Then read the README in the folder it answers:

- `bin/fastsim-bundle` makes a release bundle (`__DEV__` false, so `qa.register` must not sit inside `if (__DEV__)`). A screen or sheet the app shows only under `__DEV__` (a test sign-in sheet) is never drawn there, while headless (`__DEV__` true) shows it: a FastSim failure at a testID the source draws behind `__DEV__` says so in its reasons. Give such a case `targets: [headless]`.
- `case run --on fastsim:ios` (or `fastsim:android`; that platform's last bundle) and `--host-command '<dir>/bin/fastsim-run <bundle> {port}'` give each case its own FastSim host: nothing carries over, `--keep-hosts` or not. No bundle yet: the run makes `.lynkeus/fastsim-<platform>`. Changed inputs, no token, or without `build.env`: bundled again first (`build.env` over this environment), or refused with the command: never report on old code.
- `fastsim start [bundle] [--platform]` (makes it when missing) starts a host to look around (with the config's `launch`): until `fastsim stop` the session drives only it (`[FastSim iOS]`).
- No network past this machine: mock other servers (`app.mock`).

When the service refuses (not enabled, a key without "May download Lynkeus FastSim"), tell the person what it said (they ask at admin@lynkeus.io) and carry on with headless or a device; never retry with other credentials.
