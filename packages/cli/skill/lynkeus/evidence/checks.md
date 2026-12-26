# Checks that fail or warn: a control's state, busy presses, asserts, requests

- `app.see: { target: "#pay", enabled: false }` checks the control is there and disabled (`true`: enabled). `props` belongs to `event`: without `event` the step fails, as it checked nothing.
- `app.press: { target: "#row-0", text: "Pay" }` presses that text inside the target, as `within` does.
- A press waits up to 1.5 s for requests in flight to land. One that still came on a loading screen and changed nothing is a warning, and the next step's failure names it first: wait for what the screen loads before pressing.
- A scroll search (in `app.see` or `app.press`) that leaves the screen, to another route or by closing the sheet it searched, stops there and names where the app went.
- `assert: { path: accounts.length, equals: 2 }` reads a list's length; `matches` reads a list or an object as its JSON.
- `assert: { path: balance, near: 125, timeoutMs: 5000 }` reads the backend again until the value holds, for a change the backend books a moment after the screen shows it (a credit, a job); without `timeoutMs` it reads once. Use it instead of an `app.wait: <ms>` before the assert.
- A request written as one regex takes several methods: `^(PUT|POST|PATCH) .+/pin`.
- `timeoutMs` is wall-clock time, on FastSim too; the app's own clock there: `troubleshooting` `app-clock`.
