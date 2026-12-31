# Fixtures

How a case prepares and reads a backend. Lynkeus knows nothing about any backend: a project writes a **fixtures
server** in whatever language its backend speaks, and Lynkeus talks to it through the contract on this page.
`lynkeus case init` writes a small one to start from.

Protocol version: **1** (`FIXTURES_PROTOCOL` in `lynkeus-protocol`, with the types below).

## The connection

`cases.fixtures` in `lynkeus.config.json` names one long-lived command:

```json
{ "cases": { "fixtures": { "command": "./fixtures.sh", "cwd": ".", "timeoutMs": 120000 } } }
```

`cwd` is relative to the config file (default: the app's folder), `env` adds variables to the command's environment, and
`timeoutMs` (120000 by default) is how long one answer may take. Lynkeus starts it once per run (once per job with `--jobs`), writes one JSON object per line to its stdin and reads
one JSON object per line from its stdout, in order. The command runs through a shell, so `${VAR:-default}` works. It
may print anything to stderr. Lynkeus closes stdin when the run ends; the server then exits.

## A step

Every step a case writes that is not Lynkeus's own (`app.*`, `assert`, `exec`, a macro) goes to the server:

```
→ {"command": "create_user", "params": {"role": "member", "as": "u"}, "env": {"ROLE": "member", "AS": "u"}, "case": "sign-up"}
← {"ok": true, "user_id": "u_1", "email": "ana@example.com"}
```

- `params`: the step as the case wrote it, after `{{alias.field}}` and `{{env.X}}` are filled in. `env`: the same,
  flattened to upper-case strings, for a server that hands them to a script as environment variables.
- `case`: the id of the case the step belongs to. One connection serves case after case (with `--jobs`, one per job),
  so a server that derives values from what it was asked before (the third user made, a seed from the step) can start
  each case afresh when `case` changes, and give a case the same values whether it runs alone or after others.
- `request`: a name for this request (`lk-12`). Repeat it in the answer (`"request": "lk-12"`) and Lynkeus passes over
  an answer to another request; a server that ignores it works as before, its answers paired with requests by order.
- An answer that does not come within `timeoutMs` fails the step, and the next request goes on a new connection (the
  command is started again), so a late answer never reaches another step. A step given up earlier (its own `timeoutMs`
  plus 30 s, or the run stopped) lets go of its connection too.
- With `--jobs`, a request fails before `timeoutMs` when it clearly hangs: it has waited 30 s or more, five like it
  sent later were answered on other connections, and it has waited ten times what the slowest of them took.
- Once a request ran out of time and nothing has been answered since on any connection, Lynkeus sends
  `lynkeus.describe` before the next one (if the server answered it when the run began). With no answer in 20 s, or three
  times what the first one took, that step fails without being sent, so a server that is gone does not cost each case
  the whole of `timeoutMs`. One that is back serves the step as usual.
- The answer is any JSON object. `as: u` in the case keeps it, and later steps read `{{u.user_id}}`.
- A failure answers `"ok": false` and an `error`; the step and the case fail with that error. One with no reason (no `error`, or one that ends at a colon) is asked once more, with a warning: a command that died before it printed.
- `inspect` is the command `assert` calls (`cases.inspect` renames it): it answers the state an assertion reads.

## Describing the server

Before the first case Lynkeus sends `{"command": "lynkeus.describe", "params": {}, "env": {}}`. A server answers
what it can do:

```json
{
  "protocol": 1,
  "catalog": [
    {
      "name": "set_subscription",
      "summary": "Puts the user's subscription in a state",
      "params": { "user": "the user it applies to", "state": "active, expired or grace" },
      "produces": ["expired subscription", "subscription in grace"],
      "example": { "state": "expired" }
    }
  ],
  "commands": [
    "inspect",
    "set_subscription",
    {
      "name": "create_user",
      "summary": "A user who can sign in, with the given role and status",
      "params": {
        "role": { "values": ["member", "admin"], "required": true },
        "status": { "values": ["active", "suspended"], "default": "active" }
      },
      "example": { "role": "member" },
      "answers": ["user_id", "email"],
      "changes": true
    }
  ]
}
```

- `commands` lists names, descriptions (`FixtureCommand`), or both. A server that lists names only is valid.
- `catalog` is the way to describe them while `commands` stays a list of names (what older Lynkeus versions read):
  one entry per command, `{ "name", "summary", "params": { "NAME": "what it is" }, "produces": [...], "example" }`.
  A param may be a one-line description or a `FixtureParam` object. An entry adds to the command of that name in
  `commands`, and one `commands` does not name is added. Describe every command: a list of bare names tells a model
  nothing about which one builds the state a screen needs, and it stops using them.
- `produces` lists the backend states a command leaves behind, in the words a screen or a request would use (`loan
  history`, `expired membership`). `case coverage` and `case new` match them, and the summary and name, against the
  screen's route, the files it imports and the request that answered empty, to suggest a fixture (a hint, never
  applied by itself).
- With the list, a case that names a command nobody answers is refused before anything runs, instead of failing
  halfway with the backend already changed.
- A description lets whoever writes a case (a person, `lynkeus case new`, a model over MCP) choose a setup without
  reading the server's code: `summary` says what state it makes or reads, `params` what it takes, `example` one call
  that works, `answers` what a later step can read, and `changes: false` marks a command that only reads.
- `down` says the server runs but cannot serve (its database is down); the run stops there and says why.
- A server that answers `"ok": false` to `lynkeus.describe` has its cases run unchecked.

Lynkeus has one more command of its own: `{"command": "lynkeus.ahead", "params": {}}`, sent on a connection that makes
setups ahead of the cases (`--ahead`), so a server can tell that what it prepares is not for a case running now. Its
answer is ignored; a server that does not know it may answer anything.

## Safety

A fixtures server changes a database. It must refuse anything that is not a local, disposable one: check the
database's host and name before the first command, and refuse to run inside a web server or a console.

## Checking a server

```sh
npx lynkeus fixtures check      # does it answer lynkeus.describe as this page says? changes nothing
npx lynkeus fixtures describe   # each command, its summary, parameters, what it produces and an example
npx lynkeus fixtures describe --search subscription   # only the commands about these words
```

Both are MCP tools too, so a model writing cases can read what the backend can do. What a server last described
(to `fixtures describe` or before a run) is kept in `.lynkeus/fixtures-described.json`, and `fixtures describe` shows
it for a day without starting the server: a server that boots a backend framework takes longer than an MCP client
waits. `--fresh` asks the server again.
