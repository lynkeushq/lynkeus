# FastSim: install, bundle, run, refusals

Optional, enabled by Lynkeus per organization; use it only when the person asks or the organization has it. `fastsim install --platform ios|android` needs the sign-in a member saved with `lynkeus login` in a terminal (you cannot: ask) or, in CI, `LYNKEUS_CLOUD_KEY`. Then read the README in the folder it answers:

- `bin/fastsim-bundle` makes a release bundle (`__DEV__` false, so `qa.register` must not sit inside `if (__DEV__)`).
- `case run --on fastsim:ios` (or `fastsim:android`: FastSim and that platform's last bundle) and `--host-command '<dir>/bin/fastsim-run <bundle> {port}'` give every case a FastSim host of its own: nothing carries over from the case before, `--keep-hosts` or not. No bundle yet: the run makes `.lynkeus/fastsim-<platform>` (1-2 min). Changed inputs or no token: bundled again first (set `EXPO_PUBLIC_` vars here), or refused with the command.
- `fastsim start [bundle] [--platform]` (makes it when missing) starts a host on its own port to look around: until `fastsim stop` the session drives only it (answers start `[FastSim iOS]`).
- No network past this machine: mock other servers (`app.mock`).

When the service refuses (not enabled, a key without "May download Lynkeus FastSim"), tell the person what it said (they ask at admin@lynkeus.io) and carry on with headless or a device; never retry with other credentials.
