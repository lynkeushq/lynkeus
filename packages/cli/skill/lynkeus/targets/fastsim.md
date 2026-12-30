# FastSim: install, bundle, run, refusals

Optional, enabled per organization; only when the person asks or the organization has it. `fastsim install --platform ios|android` needs the sign-in a member saved with `lynkeus login` in a terminal (you cannot: ask) or, in CI, `LYNKEUS_CLOUD_KEY`. Then read the README in the folder it answers:

- `bin/fastsim-bundle` makes a release bundle (`__DEV__` false: no `qa.register` inside `if (__DEV__)`; what only a dev build shows, as a test sign-in, needs an env var too, in `build.env`).
- `case run --on fastsim:ios` (or `fastsim:android`; that platform's last bundle) and `--host-command '<dir>/bin/fastsim-run <bundle> {port}'` give each case its own FastSim host: nothing carries over, `--keep-hosts` or not. No bundle yet: the run makes `.lynkeus/fastsim-<platform>`. Changed inputs, no token or `build.env`: bundled again first, or refused with the command: never report on old code.
- `fastsim start [bundle] [--platform]` (makes it when missing) starts a host to look around (with the config's `launch`): until `fastsim stop` the session drives only it (`[FastSim iOS]`).
- No network past this machine: mock other servers (`app.mock`).

When the service refuses (not enabled, a key without "May download Lynkeus FastSim"), tell the person (they ask at admin@lynkeus.io) and carry on with headless or a device; never retry with other credentials.
