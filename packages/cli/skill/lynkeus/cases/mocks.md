# Mocks: app.mock, errors, lost answers, loading states

- `app.mock: { route: "GET /v1/feed", status: 500, body: {...} }` answers in place of the server (one method or none, then a path and query; `*` is one segment, `**` any number, a leading `^` a regex: `GET ^/api/user$`); `lost: true` lets the server act and loses the answer. `{ clear: true }` drops the rules.
- One field of a real answer: `app.mock: { route: "GET /api/user", patch: { can_serve: "no" } }` merges the object into the server's JSON; a list replaces, `{ $add: [x] }` or `{ $remove: [x] }` edits it; `remove: [user, items.0]` deletes paths.
- WebSocket messages, which can undo a mocked answer: `app.mock: { socket: "/cable", message: "balance", drop: true }` (parts of the URL and of the text); or `hold`, `patch`, `remove`.
- On FastSim, `app.mock` steps before any other app step answer the app's first requests, unless they patch, contain `{{…}}` or sit under `on:`. Each case starts with no mocks, and a rule it sets lasts the case (`app.relaunch` included). A mocked request reads `(mocked)` in the evidence. A rule no request matched is a warning saying why. `optional: true` (a macro's rule not every case needs): no warning.
- A loading state: `app.mock: { route, hold: true }`, the steps that look, then `app.mock: { release: true }`.
