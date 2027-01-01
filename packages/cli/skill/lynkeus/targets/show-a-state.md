# Show a person the app in a state

"Open the app signed in as a user with a balance" is not a test: nothing to write, nothing to report.

1. `fastsim_start` with `window: true`: the app opens in a window (a Mac). With `backend: { up, ready }` in lynkeus.config.json a backend that is down is started first.
2. `fixtures_describe` (with `search`) finds the data commands; `cases.macros` holds the sign-in.
3. `steps` runs them on that app and leaves it there:

```yaml
- create_user: { as: u }
- app.login: { as: u }
```

A name given with `as` lasts for later `steps` calls (`fresh` forgets). `pace: 500` slows the steps for someone watching. Then `press`, `type` and `screen` go on from there; `screenshot` keeps a picture. The app stays until `fastsim_stop` or the end of the session.

From a shell, or to end on the screen of a case that exists: `case run <case> --on fastsim:ios --leave-open` (`case close` closes it), `--shot <file.png>` for a picture of its last screen, `--pace <ms>`.

If the data commands or the backend are missing, say what `setup_guide` lists as not prepared: that part is an engineer's, once.
