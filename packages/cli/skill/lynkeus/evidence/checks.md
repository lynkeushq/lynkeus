# Checks that fail or warn: a control's state, busy presses, asserts, requests

- `app.see: { target: "#pay", enabled: false }` checks the control is there and disabled (`true`: enabled). `props` belongs to `event`: without `event` the step fails, as it checked nothing.
- `app.press: { target: "#row-0", text: "Pay" }` presses that text inside the target, as `within` does.
- A press waits up to 1.5 s for requests in flight to land. One that still came on a loading screen and changed nothing is a warning, and the next step's failure names it first: wait for what the screen loads before pressing.
- `assert: { user: u, path: accounts.length, equals: 2 }` asks the `inspect` fixture for one path (`.length`: a list's). It takes `equals`, `near` (within 0.01), `gte`, `lte`, `includes` (part of a text, or a list's item; an object by its fields), `matches` (a regex; a list or object as JSON), `present`, `absent`.
- `assert: { path: balance, near: 125, timeoutMs: 5000 }` reads again until the value holds, for a change booked after the screen shows it; without `timeoutMs` it reads once. Never an `app.wait: <ms>` before it.
- A request written as one regex takes several methods: `^(PUT|POST|PATCH) .+/pin`.
- `timeoutMs` is wall-clock time, on FastSim too; the app's own clock there: `troubleshooting` `app-clock`.
