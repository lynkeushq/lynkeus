# FastSim: install, bundle, run, refusals

Enabled per org; only when asked or the org has it. `fastsim install --platform ios|android` needs a member's saved `lynkeus login` (you cannot sign in: ask) or, in CI, `LYNKEUS_CLOUD_KEY`. Then its README:

- `bin/fastsim-bundle` makes a release bundle (`__DEV__` false: no `qa.register` in `if (__DEV__)`; dev-only things (test sign-in) need an env var, in `build.env`).
- `case run --on fastsim:ios` (`fastsim:android`; its last bundle) and `--host-command '<dir>/bin/fastsim-run <bundle> {port}'` give each case its own host, `--keep-hosts` or not. No bundle yet: the run makes `.lynkeus/fastsim-<platform>`. Changed inputs, no token or `build.env`: bundled again first, or refused with the command: never report on old code.
- `fastsim start [bundle] [--platform]` (makes it if missing) starts a host to explore (config's `launch`): until `fastsim stop` the session drives only it (`[FastSim iOS]`).
- Reaches this machine and `network.allow` hosts (never production); mock the rest.

Licensed online: hosts check in with lynkeus.io at start and while running; on revoke/expiry, lost key/seat or altered binary they stop with code 5. On a refusal (not enabled, key without "May download Lynkeus FastSim") or such a stop, tell the person (admin@lynkeus.io) and use headless or a device; never other credentials or a copied folder (org/machine-bound).
