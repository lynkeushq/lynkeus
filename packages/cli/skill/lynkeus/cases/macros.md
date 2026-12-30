# Macros: one step for steps several cases repeat

`cases.macros` in `lynkeus.config.json` names a step and the steps it stands for; a case calls it as one step (`- app.signedIn: { user: u }`). Steps several cases open with belong in one: `case coverage` suggests it.

```json
"macros": {
  "app.signedIn": [
    { "app.call": { "command": "signIn", "params": { "user": "{{param.user}}" } } },
    { "when": "wait", "do": { "app.wait": "{{param.wait}}" } },
    { "on": "device", "do": [{ "app.press": { "target": "#dismiss-banner", "optional": true } }] }
  ]
}
```

`when` runs a block only if the case passed that parameter (or `"x=value"`), `unless` the opposite, `on` keeps it to one target; `do` is one step or a list.
- `on` takes every condition of a case's `on:` block, `has:<command>` included: `{ "on": "has:session", "do": { "app.call": { "command": "session" } } }` runs only where the app registered `session` (`!has:session` for the other builds). A call under any `on` block is left out of the "app registers no command" check; it fails only if it runs where the command is missing.
- A failing step inside a macro or an `app.run` flow is named: `in app.pin step 1/2 …, in keypad.json step 3/3 waitFor …`.
- Fixtures, `assert` and `exec` also run between app steps (move the backend on while a screen is open, then refresh).
